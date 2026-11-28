// Webhook de WhatsApp Cloud API (Meta) — recibe las respuestas de
// los pacientes y contesta solo. Esta es la URL que se pega en Meta:
// https://vincimia-agenda.pages.dev/api/webhook/whatsapp
//
// GET: verificación de Meta (hub.verify_token debe ser igual a
// WHATSAPP_VERIFY_TOKEN). POST: mensajes entrantes.
// - El paciente escribe "confirmo" o "sí" → su próxima cita en
//   pendiente se confirma y se marca whatsapp_confirmed = true.
// - Escribe "cancelar" o "no" → se cancela su próxima cita.
// - Pregunta por su propia cita (fecha/hora) → se le contesta su
//   próxima cita (fecha, hora, servicio y doctor) y se le pide que
//   escriba Confirmo o Cancelar.
// - Cualquier otra pregunta → contesta el cerebro unificado
//   (src/lib/unified-bot.ts: Gemini, luego Groq, luego respuestas
//   locales demo) y, si quiere agendar, le manda el link de reserva
//   (plantilla link_reserva). Un número sin cita también recibe al
//   cerebro, con la org piloto.
// Solo actúa sobre citas en la nube y solo sobre el número del
// paciente (se busca por teléfono). Nunca simula: sin token, no
// contesta. Los mensajes que cobra Meta son los que envía la clínica;
// los que manda el paciente nunca se cobran.

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import { formatClinicDate, formatClinicTime } from "@/lib/clinic-time";
import {
  isFirstVisitCloud,
  loadAppointmentFull,
  loadOrg,
} from "@/lib/server-appointments";
import {
  normalizeStoredPhone,
  sendWhatsAppText,
  whatsappConfigured,
  whatsappVerifyToken,
} from "@/lib/whatsapp";
import { DEMO_ORG_ID } from "@/lib/demo-data";
import {
  demoReply,
  detectaIntencionCita,
  replyWithAI,
  sendBookingLinkToPatient,
} from "@/lib/unified-bot";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge") ?? "";
  const expected = whatsappVerifyToken();
  if (mode === "subscribe" && expected && token === expected) {
    return new Response(challenge, { status: 200 });
  }
  return Response.json(
    { ok: false, message: "Token de verificación incorrecto." },
    { status: 403 }
  );
}

interface IncomingMessage {
  from?: string;
  text?: { body?: string };
  type?: string;
}

function findPhoneDigits(phone: string): string {
  return phone.replace(/\D/g, "");
}

/** El paciente pregunta por su propia cita (fecha/hora): el cerebro
 *  no conoce la cita, así que se le contesta el resumen como antes. */
function preguntaSobreSuCita(textLower: string): boolean {
  return /mi cita|a que hora|a qué hora|cuando es|cuándo es|que dia|qué día|donde es|dónde es|donde queda|dónde queda|fecha de mi|hora de mi|mi horario|tengo cita/.test(
    textLower
  );
}

/** Contesta con el cerebro unificado (Gemini, luego Groq, luego las
 *  respuestas locales demo) y, si quiere agendar, le manda el link
 *  de reserva (plantilla link_reserva, llega también fuera de la
 *  ventana de 24 horas). */
async function replyWithBrain(
  to: string,
  org: { name: string; slug: string },
  originalText: string,
  patientName: string | null
): Promise<void> {
  const ai = await replyWithAI(org.name, originalText);
  const demo = demoReply(originalText, org.name);
  const reply = ai?.reply ?? demo.reply;
  await sendWhatsAppText(to, reply).catch(() => undefined);
  if (detectaIntencionCita(originalText) || demo.wantsBooking) {
    await sendBookingLinkToPatient(to, org, { patientName }).catch(
      () => undefined
    );
  }
}

export async function POST(req: Request) {
  const supabase = supabaseServer();
  if (!supabase || !whatsappConfigured()) {
    // Meta reintenta solo: se responde 200 para no entrar en bucle,
    // pero no se contesta nada sin configuración.
    return Response.json({ ok: false, message: "WhatsApp no configurado." });
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: true });
  }
  const entries = (body.entry as unknown[] | undefined) ?? [];
  for (const entry of entries) {
    const changes = ((entry as { changes?: unknown[] }).changes ?? []) as {
      value?: { messages?: IncomingMessage[] };
    }[];
    for (const change of changes) {
      const messages = change.value?.messages ?? [];
      for (const msg of messages) {
        if (msg.type !== "text" || !msg.from || !msg.text?.body) continue;
        const fromDigits = findPhoneDigits(msg.from);
        const text = msg.text.body.trim().toLowerCase();
        // Se busca el contacto por el teléfono COMPLETO en
        // internacional (52… México, 1… Estados Unidos): los
        // últimos 10 dígitos de un número de EUA podían coincidir
        // con un contacto mexicano distinto. Meta manda el número
        // en E.164 sin "+", así que el país se detecta solo.
        const fromNormalized = normalizeStoredPhone(fromDigits);
        const { data: contacts } = await supabase
          .from("contacts")
          .select("id, organization_id, full_name, phone");
        const contact = (
          contacts as
            | { id: string; organization_id: string; full_name: string; phone: string }[]
            | null
        )?.find(
          (c) => normalizeStoredPhone(c.phone) === fromNormalized
        );
        if (!contact) {
          // Nuevo paciente: el cerebro unificado contesta (precios,
          // póliza, valoración) y le pasa el link de reserva si
          // quiere agendar. Si el bot está apagado, el mensaje de
          // antes.
          const pilotOrg = await loadOrg(supabase, DEMO_ORG_ID);
          if (pilotOrg?.whatsapp_bot_enabled) {
            await replyWithBrain(
              normalizeStoredPhone(msg.from) ?? msg.from,
              pilotOrg,
              msg.text.body.trim(),
              null
            );
          } else {
            await sendWhatsAppText(
              normalizeStoredPhone(msg.from) ?? msg.from,
              "Hola, gracias por escribir a Vincimia Agenda. No encontramos una cita con este número. Llama a la clínica para agendar."
            ).catch(() => undefined);
          }
          continue;
        }
        const org = await loadOrg(supabase, contact.organization_id);
        if (!org || !org.whatsapp_bot_enabled) continue;
        const nowISO = new Date().toISOString();
        const { data: appts } = await supabase
          .from("appointments")
          .select("id")
          .eq("organization_id", contact.organization_id)
          .eq("contact_id", contact.id)
          .in("status", ["pending", "confirmed", "on_hold"])
          .gte("start_time", nowISO)
          .order("start_time", { ascending: true })
          .limit(1);
        const apptRow = (appts as { id: string }[] | null)?.[0];
        const to = normalizeStoredPhone(msg.from) ?? msg.from;
        if (!apptRow) {
          // Sin citas próximas: el cerebro contesta su pregunta y le
          // pasa el link de reserva si quiere agendar.
          await replyWithBrain(
            to,
            org,
            msg.text.body.trim(),
            contact.full_name
          );
          continue;
        }
        const appt = await loadAppointmentFull(supabase, contact.organization_id, apptRow.id);
        if (!appt) continue;
        const date = formatClinicDate(appt.start_time);
        const time = formatClinicTime(appt.start_time);
        if (text.includes("confirmo") || text === "si" || text === "sí" || text === "acepto") {
          if (appt.status === "on_hold") {
            await sendWhatsAppText(
              to,
              `Hola ${appt.contactName}, tu cita quedó en pausa porque el doctor atiende con anticipo. La clínica te va a confirmar los horarios propuestos.`
            ).catch(() => undefined);
            continue;
          }
          await supabase
            .from("appointments")
            .update({ status: "confirmed", whatsapp_confirmed: true })
            .eq("id", appt.id);
          await sendWhatsAppText(
            to,
            `Listo, ${appt.contactName}, tu cita de ${appt.serviceName} el ${date} a las ${time} quedó confirmada. Te esperamos.`
          ).catch(() => undefined);
        } else if (text.includes("cancelar") || text === "no" || text.includes("no puedo")) {
          await supabase
            .from("appointments")
            .update({ status: "cancelled" })
            .eq("id", appt.id);
          await sendWhatsAppText(
            to,
            `Entendido, ${appt.contactName}, tu cita de ${appt.serviceName} el ${date} a las ${time} quedó cancelada. Cuando quieras, puedes agendar otra.`
          ).catch(() => undefined);
        } else if (preguntaSobreSuCita(text)) {
          const first = await isFirstVisitCloud(supabase, appt);
          const summary =
            `Hola ${appt.contactName}, tienes una cita de ${appt.serviceName}` +
            `${appt.doctorName ? ` con ${appt.doctorName}` : ""} el ${date} a las ${time} ` +
            `(${appt.status === "confirmed" ? "confirmada" : appt.status === "on_hold" ? "en pausa, esperando los horarios del doctor" : "pendiente de confirmar"}).` +
            (first
              ? " Te recomendamos llegar 15 minutos antes para llenar tu historial clínico."
              : "") +
            " Responde Confirmo para confirmar o Cancelar para cancelarla.";
          await sendWhatsAppText(to, summary).catch(() => undefined);
        } else {
          // Cualquier otra pregunta: el cerebro unificado contesta.
          // Si la cita sigue pendiente, se le recuerda que puede
          // confirmarla con un "Confirmo".
          await replyWithBrain(
            to,
            org,
            msg.text.body.trim(),
            contact.full_name
          );
          if (appt.status === "pending") {
            await sendWhatsAppText(
              to,
              `Por cierto, tienes una cita de ${appt.serviceName} el ${date} a las ${time} pendiente de confirmar. Responde Confirmo para confirmarla.`
            ).catch(() => undefined);
          }
        }
      }
    }
  }
  return Response.json({ ok: true });
}
