// Reserva por chat (sin link) — creación pública.
// POST /api/chat-booking/create
//   { slug, canal, sender_id?, nombre, telefono?, servicio,
//     fecha, hora }
// La usa el formulario que se abre dentro de Messenger (webview) y
// cualquier canal que ya tenga los datos del paciente. Es una ruta
// pública (el paciente no tiene cuenta ni secreto), así que lleva
// límite de intentos por IP (10 por minuto) y solo crea citas en
// pendiente. Nunca borra ni cambia citas existentes, nunca crea
// evento de Google ni manda confirmación (eso sigue apagado).
// Si viene sender_id con canal facebook/instagram, se le manda al
// paciente un mensaje corto por ese canal confirmando el registro
// (best effort: si el canal no está conectado, no se manda nada).

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import {
  CHAT_CHANNEL_LABEL,
  buildRegistroMessage,
  chatServiceByKey,
  createChatAppointment,
  type ChatChannel,
} from "@/lib/server-chat-booking";
import { graphSend } from "@/lib/meta-channels";

const hits = new Map<string, { count: number; resetAt: number }>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now > entry.resetAt) {
    hits.set(ip, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  entry.count += 1;
  return entry.count > 10;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const CANALES: Record<string, ChatChannel> = {
  messenger: "messenger_webview",
  facebook: "messenger_webview",
  instagram: "instagram_dm",
  tiktok: "tiktok_dm",
  whatsapp: "whatsapp_flow",
};

export async function POST(req: Request) {
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("cf-connecting-ip") ||
    "sin-ip";
  if (rateLimited(ip)) {
    return Response.json(
      { ok: false, message: "Demasiados intentos. Espera un minuto e inténtalo de nuevo." },
      { status: 429 }
    );
  }
  const supabase = supabaseServer();
  if (!supabase) {
    return Response.json(
      { ok: false, message: "Supabase no configurado en el servidor." },
      { status: 503 }
    );
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, message: "JSON inválido." }, { status: 400 });
  }
  const slug = String(body.slug ?? "clinica-dentiplus").trim().toLowerCase();
  const canal = CANALES[String(body.canal ?? "messenger").trim().toLowerCase()] ?? "messenger_webview";
  const senderId = body.sender_id ? String(body.sender_id) : null;
  const nombre = String(body.nombre ?? "").trim();
  const telefono = body.telefono ? String(body.telefono).trim() : null;
  const servicio = String(body.servicio ?? "").trim();
  const fecha = String(body.fecha ?? "").trim();
  const hora = String(body.hora ?? "").trim();
  if (!nombre || !servicio || !DATE_RE.test(fecha) || !TIME_RE.test(hora)) {
    return Response.json(
      { ok: false, message: "Faltan el nombre, el tratamiento, la fecha o la hora." },
      { status: 400 }
    );
  }
  const service = chatServiceByKey(servicio);
  if (!service) {
    return Response.json({ ok: false, message: "Tratamiento no reconocido." }, { status: 400 });
  }
  const res = await createChatAppointment(supabase, {
    orgSlug: slug,
    source: canal,
    fullName: nombre,
    phone: telefono,
    serviceKey: servicio,
    date: fecha,
    time: hora,
    idempotencyKey: senderId
      ? `${canal}:${senderId}:${fecha}:${hora}:${servicio}`
      : `${canal}:${nombre}:${fecha}:${hora}:${servicio}`,
  });
  if (!res.ok) {
    return Response.json(
      { ok: false, conflict: res.motivo === "ocupado", message: res.mensaje },
      { status: res.motivo === "ocupado" ? 409 : 400 }
    );
  }
  // Aviso corto por el mismo canal (si está conectado): la cita
  // quedó REGISTRADA, no confirmada; la clínica confirma después.
  if (senderId && (canal === "messenger_webview" || canal === "instagram_dm")) {
    const metaChannel = canal === "messenger_webview" ? "facebook" : "instagram";
    await graphSend(
      metaChannel,
      senderId,
      buildRegistroMessage({
        servicio: res.servicio,
        fecha: res.fecha,
        horaInicio: res.horaInicio,
        conWhatsApp: Boolean(telefono),
      })
    ).catch(() => undefined);
  }
  return Response.json({
    ok: true,
    appointment_id: res.citaId,
    status: "pending",
    canal: CHAT_CHANNEL_LABEL[canal],
    servicio: res.servicio,
    precio: res.precio,
    fecha: res.fecha,
    hora: res.horaInicio,
    lugar: res.lugar,
    duplicada: res.duplicada,
    message: buildRegistroMessage({
      servicio: res.servicio,
      fecha: res.fecha,
      horaInicio: res.horaInicio,
      conWhatsApp: Boolean(telefono),
    }),
  });
}
