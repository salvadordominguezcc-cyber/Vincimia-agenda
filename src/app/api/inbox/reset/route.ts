// Reinicia una conversación de la bandeja: borra su historial de
// mensajes (inbox_messages) y el estado de reserva en curso del bot
// (chat_booking_states) para ese contacto, y deja la conversación
// abierta y sin asignar. El bot vuelve a empezar desde cero con ese
// contacto la próxima vez que escriba. NO borra citas, pacientes,
// servicios ni ningún otro dato: solo el chat.
// POST /api/inbox/reset
//   { organization_id, conversation_id }
//   Authorization: Bearer <excel_webhook_secret de la organización>
// conversation_id debe ser el UUID de la nube (las conversaciones de
// ejemplo del panel, "conv-...", se reinician solo en el aparato y
// nunca llegan aquí).

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import { loadOrg } from "@/lib/server-appointments";
import { normalizeStoredPhone } from "@/lib/phone";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: Request) {
  const supabase = supabaseServer();
  if (!supabase) {
    return Response.json({ ok: false, message: "Supabase no configurado." }, { status: 503 });
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, message: "JSON inválido." }, { status: 400 });
  }
  const organizationId = String(body.organization_id ?? "");
  const conversationId = String(body.conversation_id ?? "").trim();
  const secret = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!organizationId || !conversationId || !secret) {
    return Response.json(
      { ok: false, message: "Faltan organization_id, conversation_id o el secreto." },
      { status: 400 }
    );
  }
  if (!UUID_RE.test(conversationId)) {
    return Response.json(
      { ok: false, message: "conversation_id debe ser el UUID de la conversación en la nube." },
      { status: 400 }
    );
  }
  const org = await loadOrg(supabase, organizationId);
  if (!org) {
    return Response.json({ ok: false, message: "Organización no encontrada." }, { status: 404 });
  }
  const { data: secretOk } = await supabase
    .from("organizations")
    .select("id")
    .eq("id", organizationId)
    .eq("excel_webhook_secret", secret)
    .single();
  if (!secretOk) {
    return Response.json({ ok: false, message: "Secreto inválido." }, { status: 401 });
  }
  const { data: conv, error: convError } = await supabase
    .from("conversations")
    .select("id, contact_phone, meta_sender_id")
    .eq("id", conversationId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (convError || !conv) {
    return Response.json(
      { ok: false, message: "Conversación no encontrada en esta organización." },
      { status: 404 }
    );
  }
  const row = conv as { contact_phone?: string | null; meta_sender_id?: string | null };
  // 1) Historial del chat: todos los mensajes de la conversación.
  const { data: msgs } = await supabase
    .from("inbox_messages")
    .select("id")
    .eq("conversation_id", conversationId);
  const deletedMessages = Array.isArray(msgs) ? msgs.length : 0;
  const { error: delError } = await supabase
    .from("inbox_messages")
    .delete()
    .eq("conversation_id", conversationId);
  if (delError) {
    return Response.json(
      { ok: false, message: `No se pudo borrar el historial: ${delError.message}` },
      { status: 500 }
    );
  }
  // 2) Estado de reserva en curso del bot (Instagram / TikTok /
  // Messenger): se identifica por el remitente, que puede ser el
  // teléfono (WhatsApp) o el id de Meta (PSID/IGSID). Se borran todas
  // las variantes guardadas para ese contacto. Si la tabla 013 aún
  // no existe, no hay estado que borrar y se sigue igual.
  const senderIds = [
    ...new Set(
      [row.contact_phone, normalizeStoredPhone(row.contact_phone ?? ""), row.meta_sender_id]
        .filter((v): v is string => !!v && v.trim().length > 0)
        .map((v) => v.trim())
    ),
  ];
  let clearedBookingState = false;
  if (senderIds.length > 0) {
    const { error: stateError } = await supabase
      .from("chat_booking_states")
      .delete()
      .eq("organization_id", organizationId)
      .in("sender_id", senderIds);
    if (!stateError) {
      clearedBookingState = true;
    } else if (!/42P01|PGRST205|does not exist/i.test(stateError.message ?? "")) {
      return Response.json(
        { ok: false, message: `No se pudo reiniciar el estado del bot: ${stateError.message}` },
        { status: 500 }
      );
    }
  }
  // 3) La conversación queda: abierta, sin asignar y sin último
  // mensaje, para que vuelva a aparecer vacía en la bandeja.
  const { error: resetError } = await supabase
    .from("conversations")
    .update({
      status: "abierta",
      assigned_to: null,
      assigned_role: null,
      last_message: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", conversationId);
  if (resetError) {
    return Response.json(
      { ok: false, message: `No se pudo reiniciar la conversación: ${resetError.message}` },
      { status: 500 }
    );
  }
  return Response.json({
    ok: true,
    deletedMessages,
    clearedBookingState,
    message: `Conversación reiniciada: se borraron ${deletedMessages} mensaje(s) y el bot vuelve a empezar desde cero con este contacto.`,
  });
}
