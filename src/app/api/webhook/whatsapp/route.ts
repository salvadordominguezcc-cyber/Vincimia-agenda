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
// - Nota de voz → se transcribe con Groq Whisper y entra como si
//   el paciente la hubiera escrito (en la bandeja queda marcada
//   "[Nota de voz transcrita] …"); si no se puede transcribir, se
//   le pide que lo escriba por texto.
// - Cualquier otra pregunta → contesta el cerebro unificado
//   (src/lib/unified-bot.ts: Groq, luego DeepSeek, luego respuestas
//   locales demo) y, si quiere agendar, le manda el link de reserva
//   (plantilla link_reserva). Un número sin cita también recibe al
//   cerebro, con la org piloto.
// Solo actúa sobre citas en la nube y solo sobre el número del
// paciente (se busca por teléfono). Nunca simula: sin token, no
// contesta. Los mensajes que cobra Meta son los que envía la clínica;
// los que manda el paciente nunca se cobran.

export const runtime = "edge";

import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/supabase";
import { recordWhatsAppMessage } from "@/lib/inbox-record";
import { formatClinicDate, formatClinicTime } from "@/lib/clinic-time";
import {
  isFirstVisitCloud,
  loadAppointmentFull,
  loadOrg,
} from "@/lib/server-appointments";
import {
  downloadWhatsAppMedia,
  normalizeStoredPhone,
  sendWhatsAppText,
  whatsappConfigured,
  whatsappVerifyToken,
} from "@/lib/whatsapp";
import { transcribeVoiceNote } from "@/lib/voice-transcription";
import { DEMO_ORG_ID } from "@/lib/demo-data";
import {
  demoReply,
  detectaIntencionCita,
  menuReply,
  replyWithAIBounded,
  sendBookingLinkToPatient,
} from "@/lib/unified-bot";
import {
  buildRegistroMessage,
  chatServiceByKey,
  createChatAppointment,
} from "@/lib/server-chat-booking";
import {
  newFlowToken,
  sendWhatsAppFlow,
  whatsappFlowConfigured,
} from "@/lib/whatsapp-flow";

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
  id?: string;
  from?: string;
  text?: { body?: string };
  /** Nota de voz: type "audio", el medio se baja por su id. */
  audio?: { id?: string; mime_type?: string; voice?: boolean };
  type?: string;
  interactive?: {
    type?: string;
    nfm_reply?: { response_json?: string; body?: string; name?: string };
  };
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

/** Abre el mecanismo de reserva dentro de WhatsApp: el Flow si
 *  está configurado (WHATSAPP_FLOW_ID), si no el link de reserva
 *  de antes (plantilla link_reserva). */
async function sendBookingMechanism(
  to: string,
  org: { name: string; slug: string },
  patientName: string | null
): Promise<void> {
  if (whatsappFlowConfigured()) {
    await sendWhatsAppFlow(to, newFlowToken(to)).catch(() =>
      sendBookingLinkToPatient(to, org, { patientName }).catch(
        () => undefined
      )
    );
  } else {
    await sendBookingLinkToPatient(to, org, { patientName }).catch(
      () => undefined
    );
  }
}

/** Manda un texto por WhatsApp y, si llegó, lo guarda en la bandeja
 *  de la nube como mensaje del bot. Si el envío falla, no se guarda
 *  nada (no se finge un mensaje que el paciente no recibió). Si la
 *  bandeja no existe todavía en la nube, el envío sigue igual. */
async function sendAndRecord(
  supabase: SupabaseClient,
  organizationId: string,
  to: string,
  contactName: string | null,
  text: string
): Promise<void> {
  try {
    await sendWhatsAppText(to, text);
  } catch {
    return;
  }
  await recordWhatsAppMessage(
    supabase,
    organizationId,
    to,
    contactName,
    text,
    "bot"
  ).catch(() => undefined);
}

/** Contesta con el cerebro unificado (Groq, luego DeepSeek, luego las
 *  respuestas locales demo) y, si quiere agendar, le manda el
 *  formulario dentro de WhatsApp (Flow). Si el Flow no está
 *  configurado (falta WHATSAPP_FLOW_ID), le manda el link de reserva
 *  de antes (plantilla link_reserva, llega también fuera de la
 *  ventana de 24 horas).
 *  Las respuestas del menú (1-4, ubicación, horario) se contestan
 *  ANTES de llamar a la IA: son fijas e inmediatas, y un "1" o un
 *  "Ubicacion" ya no dependen de que Groq/DeepSeek respondan a tiempo.
 *  Devuelve el texto que se le mandó al paciente (o null si no se
 *  pudo enviar), para que el webhook lo guarde en la bandeja. */
async function replyWithBrain(
  to: string,
  org: { name: string; slug: string },
  originalText: string,
  patientName: string | null
): Promise<string | null> {
  const menu = menuReply(originalText, org.name);
  if (menu) {
    const sent = await sendWhatsAppText(to, menu.reply)
      .then(() => true)
      .catch(() => false);
    if (menu.wantsBooking || detectaIntencionCita(originalText)) {
      await sendBookingMechanism(to, org, patientName);
    }
    return sent ? menu.reply : null;
  }
  // Un rechazo de la IA nunca tumba la respuesta: siempre se cae
  // a la respuesta local (demoReply).
  const ai = await replyWithAIBounded(org.name, originalText).catch(() => null);
  const demo = demoReply(originalText, org.name);
  const reply = ai?.reply ?? demo.reply;
  const sent = await sendWhatsAppText(to, reply)
    .then(() => true)
    .catch(() => false);
  if (detectaIntencionCita(originalText) || demo.wantsBooking) {
    await sendBookingMechanism(to, org, patientName);
  }
  return sent ? reply : null;
}

/** El paciente completó el Flow (formulario dentro de WhatsApp):
 *  Meta manda un mensaje interactivo con el nfm_reply. Se crea la
 *  cita pendiente con las mismas reglas del agente de voz y se le
 *  dice que su solicitud quedó registrada (la clínica confirma
 *  después por WhatsApp; Vincimia no manda confirmación). */
async function handleFlowReply(
  from: string,
  responseJson: string
): Promise<void> {
  const to = normalizeStoredPhone(from) ?? from;
  let data: {
    nombre?: string;
    tratamiento?: string;
    fecha?: string;
    hora?: string;
  };
  try {
    data = JSON.parse(responseJson) as typeof data;
  } catch {
    return;
  }
  const service = chatServiceByKey(String(data.tratamiento ?? "").trim());
  if (!service || !data.nombre || !data.fecha || !data.hora) {
    await sendWhatsAppText(
      to,
      "No me llegó completo el formulario. Escríbeme \"agendar\" y lo intentamos de nuevo."
    ).catch(() => undefined);
    return;
  }
  const supabase = supabaseServer();
  if (!supabase) return;
  const res = await createChatAppointment(supabase, {
    source: "whatsapp_flow",
    fullName: String(data.nombre).trim(),
    phone: to,
    serviceKey: service.key,
    date: String(data.fecha).trim(),
    time: String(data.hora).trim(),
    idempotencyKey: `whatsapp_flow:${to}:${data.fecha}:${data.hora}:${service.key}`,
  });
  if (res.ok) {
    await sendWhatsAppText(
      to,
      buildRegistroMessage({
        servicio: res.servicio,
        fecha: res.fecha,
        horaInicio: res.horaInicio,
        conWhatsApp: true,
      })
    ).catch(() => undefined);
    return;
  }
  if (res.motivo === "ocupado") {
    await sendWhatsAppText(
      to,
      "Ese horario se acaba de ocupar. Te abro de nuevo el formulario para que elijas otro horario."
    ).catch(() => undefined);
    if (whatsappFlowConfigured()) {
      await sendWhatsAppFlow(to, newFlowToken(to)).catch(() => undefined);
    }
    return;
  }
  await sendWhatsAppText(
    to,
    `${res.mensaje} Escríbeme "agendar" para intentarlo de nuevo.`
  ).catch(() => undefined);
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
        // Un mensaje que falle (Supabase, cita rota, envío) no debe
        // tumbar todo el lote: antes, sin este try, una excepción
        // devolvía 500 y Meta reintentaba lo mismo, y el paciente no
        // recibía nada de ese lote. Cada mensaje se intenta por
        // separado y el siguiente sigue.
        try {
        // Respuesta del Flow (formulario dentro de WhatsApp): se
        // crea la cita pendiente, con o sin contacto previo.
        if (
          msg.type === "interactive" &&
          msg.from &&
          msg.interactive?.type === "nfm_reply"
        ) {
          await handleFlowReply(
            msg.from,
            msg.interactive.nfm_reply?.response_json ?? ""
          ).catch(() => undefined);
          continue;
        }
        if (!msg.from) continue;
        // Texto o nota de voz: la nota se descarga y se transcribe
        // (Groq Whisper) y de ahí en adelante es como si el
        // paciente la hubiera escrito. En la bandeja queda marcada
        // como nota de voz transcrita. Si la transcripción falla,
        // se le pide que lo escriba por texto: nunca silencio.
        let textoPaciente = "";
        let textoBandeja = "";
        let vozSinTranscribir = false;
        if (msg.type === "audio" && msg.audio?.id) {
          const descarga = await downloadWhatsAppMedia(msg.audio.id);
          const r = descarga
            ? await transcribeVoiceNote(
                descarga.bytes,
                descarga.contentType ?? msg.audio.mime_type
              )
            : { text: null, error: "no se pudo descargar" };
          if (r.text) {
            textoPaciente = r.text;
            textoBandeja = `[Nota de voz transcrita] ${r.text}`;
          } else {
            // La razón queda en los logs de Cloudflare (error
            // corto, sin llaves): antes se descartaba y un fallo
            // de voz no dejaba rastro.
            console.warn(`[voz] no se pudo transcribir: ${r.error}`);
            vozSinTranscribir = true;
            textoBandeja = "[Nota de voz recibida, no se pudo transcribir]";
          }
        } else if (msg.type === "text" && msg.text?.body) {
          textoPaciente = msg.text.body.trim();
          textoBandeja = textoPaciente;
        } else {
          continue;
        }
        const fromDigits = findPhoneDigits(msg.from);
        const text = textoPaciente.toLowerCase();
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
        if (vozSinTranscribir) {
          // No se pudo transcribir: queda registrado y se le pide
          // que lo escriba por texto (si el bot está apagado para
          // su negocio, solo queda registrado, como con el texto).
          const orgIdVoz = contact?.organization_id ?? DEMO_ORG_ID;
          const toVoz = normalizeStoredPhone(msg.from) ?? msg.from;
          await recordWhatsAppMessage(
            supabase,
            orgIdVoz,
            toVoz,
            contact?.full_name ?? null,
            textoBandeja,
            "paciente",
            msg.id ?? null
          ).catch(() => undefined);
          // El respaldo no depende de que la org cargue: si
          // loadOrg falla o devuelve null, se manda igual (como
          // la rama de texto de desconocido). Solo se respeta el
          // interruptor cuando la org sí cargó y está apagado.
          const orgVoz = await loadOrg(supabase, orgIdVoz).catch(
            () => null
          );
          if (!orgVoz || orgVoz.whatsapp_bot_enabled) {
            await sendAndRecord(
              supabase,
              orgIdVoz,
              toVoz,
              contact?.full_name ?? null,
              "Recibí tu nota de voz, pero no la pude escuchar bien. ¿Me lo escribes por texto, por favor?"
            );
          }
          continue;
        }
        if (!contact) {
          // Nuevo paciente: el cerebro unificado contesta (precios,
          // póliza, valoración) y le pasa el link de reserva si
          // quiere agendar. Si el bot está apagado, el mensaje de
          // antes. Lo que escribió y lo que se le contestó se guardan
          // en la bandeja de la nube (si existe) para que el equipo
          // lo vea en el panel.
          const pilotOrg = await loadOrg(supabase, DEMO_ORG_ID);
          const toUnknown = normalizeStoredPhone(msg.from) ?? msg.from;
          await recordWhatsAppMessage(
            supabase,
            DEMO_ORG_ID,
            toUnknown,
            null,
            textoBandeja,
            "paciente",
            msg.id ?? null
          ).catch(() => undefined);
          if (pilotOrg?.whatsapp_bot_enabled) {
            const sentText = await replyWithBrain(
              toUnknown,
              pilotOrg,
              textoPaciente,
              null
            );
            if (sentText) {
              await recordWhatsAppMessage(
                supabase,
                DEMO_ORG_ID,
                toUnknown,
                null,
                sentText,
                "bot"
              ).catch(() => undefined);
            }
          } else {
            await sendAndRecord(
              supabase,
              DEMO_ORG_ID,
              toUnknown,
              null,
              "Hola, gracias por escribir a Vincimia Agenda. No encontramos una cita con este número. Llama a la clínica para agendar."
            );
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
        // Se guarda lo que escribió el paciente en la bandeja de la
        // nube (si existe); cada respuesta del bot se guarda después
        // de enviarse, en su rama.
        await recordWhatsAppMessage(
          supabase,
          contact.organization_id,
          to,
          contact.full_name,
          textoBandeja,
          "paciente",
          msg.id ?? null
        ).catch(() => undefined);
        if (!apptRow) {
          // Sin citas próximas: el cerebro contesta su pregunta y le
          // pasa el link de reserva si quiere agendar.
          const sentText = await replyWithBrain(
            to,
            org,
            textoPaciente,
            contact.full_name
          );
          if (sentText) {
            await recordWhatsAppMessage(
              supabase,
              contact.organization_id,
              to,
              contact.full_name,
              sentText,
              "bot"
            ).catch(() => undefined);
          }
          continue;
        }
        const appt = await loadAppointmentFull(supabase, contact.organization_id, apptRow.id);
        if (!appt) continue;
        const date = formatClinicDate(appt.start_time);
        const time = formatClinicTime(appt.start_time);
        if (text.includes("confirmo") || text === "si" || text === "sí" || text === "acepto") {
          if (appt.status === "on_hold") {
            await sendAndRecord(
              supabase,
              contact.organization_id,
              to,
              contact.full_name,
              `Hola ${appt.contactName}, tu cita quedó en pausa porque el doctor atiende con anticipo. La clínica te va a confirmar los horarios propuestos.`
            );
            continue;
          }
          await supabase
            .from("appointments")
            .update({ status: "confirmed", whatsapp_confirmed: true })
            .eq("id", appt.id);
          await sendAndRecord(
            supabase,
            contact.organization_id,
            to,
            contact.full_name,
            `Listo, ${appt.contactName}, tu cita de ${appt.serviceName} el ${date} a las ${time} quedó confirmada. Te esperamos.`
          );
        } else if (text.includes("cancelar") || text === "no" || text.includes("no puedo")) {
          await supabase
            .from("appointments")
            .update({ status: "cancelled" })
            .eq("id", appt.id);
          await sendAndRecord(
            supabase,
            contact.organization_id,
            to,
            contact.full_name,
            `Entendido, ${appt.contactName}, tu cita de ${appt.serviceName} el ${date} a las ${time} quedó cancelada. Cuando quieras, puedes agendar otra.`
          );
        } else if (preguntaSobreSuCita(text)) {
          const first = await isFirstVisitCloud(supabase, appt);
          const summary =
            `Hola ${appt.contactName}, tienes una cita de ${appt.serviceName}` +
            `${appt.doctorName ? ` con ${appt.doctorName}` : ""} el ${date} a las ${time} ` +
            `(${appt.status === "confirmed" ? "confirmada" : appt.status === "on_hold" ? "en pausa, esperando los horarios del doctor" : "pendiente de confirmar"}). ` +
            `Estamos en Plaza Pepys, segundo piso, local 5, Mexicali.` +
            (first
              ? " Te recomendamos llegar 15 minutos antes para llenar tu historial clínico."
              : "") +
            " Responde Confirmo para confirmar o Cancelar para cancelarla.";
          await sendAndRecord(
            supabase,
            contact.organization_id,
            to,
            contact.full_name,
            summary
          );
        } else {
          // Cualquier otra pregunta: el cerebro unificado contesta.
          // Si la cita sigue pendiente, se le recuerda que puede
          // confirmarla con un "Confirmo".
          const sentText = await replyWithBrain(
            to,
            org,
            textoPaciente,
            contact.full_name
          );
          if (sentText) {
            await recordWhatsAppMessage(
              supabase,
              contact.organization_id,
              to,
              contact.full_name,
              sentText,
              "bot"
            ).catch(() => undefined);
          }
          if (appt.status === "pending") {
            await sendAndRecord(
              supabase,
              contact.organization_id,
              to,
              contact.full_name,
              `Por cierto, tienes una cita de ${appt.serviceName} el ${date} a las ${time} pendiente de confirmar. Responde Confirmo para confirmarla.`
            );
          }
        }
        } catch {
          // Se sigue con el siguiente mensaje del lote.
          continue;
        }
      }
    }
  }
  return Response.json({ ok: true });
}
