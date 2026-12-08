// Webhook de TikTok Business Messaging — recibe los DMs de la
// cuenta TikTok del negocio y contesta con el bot unificado +
// reserva conversacional dentro del chat.
// POST /api/webhook/tiktok
//
// TikTok no usa verificación hub.* como Meta: la suscripción se
// hace con POST /business/webhook/update/ (app_id, secret,
// event_type DIRECT_MESSAGE, callback_url) en el portal de TikTok
// for Developers. Los eventos llegan como
// { event: "im_receive_msg", user_openid, content: "<JSON>" }.
// - Sin token, sin negocio registrado (tiktok_business_id,
//   migración 013) o sin bot activado, no se contesta nada: se
//   responde 200 para que TikTok no reintente en bucle.
// - El negocio solo puede contestar a quien le escribió primero
//   (hasta 10 mensajes por cada mensaje del usuario, 48 h).

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import {
  parseTikTokEvents,
  sendTikTokQA,
  sendTikTokText,
  tiktokConfigured,
  type TikTokIncomingEvent,
} from "@/lib/tiktok";
import {
  handleConversationalBooking,
  startConversationalBooking,
  type ConvSender,
} from "@/lib/chat-booking-conv";
import {
  buildHandoff,
  demoReply,
  detectaIntencionCita,
  menuReply,
  replyWithAIBounded,
} from "@/lib/unified-bot";

export async function GET() {
  return Response.json({
    ok: true,
    message: tiktokConfigured()
      ? "Webhook de TikTok listo."
      : "TikTok no configurado: falta TIKTOK_ACCESS_TOKEN y TIKTOK_BUSINESS_ID en Cloudflare.",
  });
}

interface OrgTikTokRow {
  id: string;
  name: string;
  slug: string;
  tiktok_bot_enabled?: boolean;
}

/** Negocio por su tiktok_business_id (migración 013). Sin la
 *  migración, la columna no existe y se devuelve null sin romper. */
async function findOrgByTikTokId(
  businessId: string
): Promise<OrgTikTokRow | null> {
  const supabase = supabaseServer();
  if (!supabase) return null;
  try {
    const { data, error } = await supabase
      .from("organizations")
      .select("id, name, slug, tiktok_bot_enabled")
      .eq("tiktok_business_id", businessId)
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return data as OrgTikTokRow;
  } catch {
    return null;
  }
}

/** Guarda el mensaje en la bandeja (best effort: hasta que se
 *  aplique la migración 013, el CHECK de channel no acepta
 *  'tiktok' y esto no guarda nada). */
async function recordTikTokMessage(
  orgId: string,
  event: TikTokIncomingEvent
): Promise<void> {
  const supabase = supabaseServer();
  if (!supabase) return;
  try {
    const { data: existing } = await supabase
      .from("conversations")
      .select("id")
      .eq("organization_id", orgId)
      .eq("channel", "tiktok")
      .eq("meta_sender_id", event.senderUniqueId)
      .limit(1)
      .maybeSingle();
    let conversationId = (existing as { id?: string } | null)?.id ?? null;
    if (!conversationId) {
      const { data: created, error } = await supabase
        .from("conversations")
        .insert({
          organization_id: orgId,
          contact_name: `TikTok ••${event.senderUniqueId.slice(-4)}`,
          contact_phone: null,
          channel: "tiktok",
          status: "abierta",
          last_message: event.text,
          meta_sender_id: event.senderUniqueId,
        })
        .select("id")
        .single();
      if (error || !created) return;
      conversationId = (created as { id: string }).id;
    } else {
      await supabase
        .from("conversations")
        .update({ last_message: event.text, updated_at: new Date().toISOString() })
        .eq("id", conversationId);
    }
    await supabase.from("inbox_messages").insert({
      organization_id: orgId,
      conversation_id: conversationId,
      sender: "paciente",
      text: event.text,
      meta_message_id: event.messageId,
      is_draft: false,
    });
  } catch {
    // La bandeja es secundaria: el webhook sigue contestando.
  }
}

function tiktokSender(conversationId: string): ConvSender {
  return {
    sendText: (text: string) => sendTikTokText(conversationId, text),
    sendQuickReplies: async (text, replies) => {
      // La tarjeta Q&A lleva la pregunta y los botones; el texto
      // completo va antes como mensaje aparte cuando no cabe en la
      // pregunta (la lista de precios, por ejemplo).
      const firstLine = text.split("\n")[0]?.trim() ?? "";
      if (text.length > 140) {
        await sendTikTokText(conversationId, text);
        await sendTikTokQA(conversationId, firstLine || "Elige una opción:", replies.map((r) => ({ text: r.title, id: r.payload })));
      } else {
        await sendTikTokQA(conversationId, text, replies.map((r) => ({ text: r.title, id: r.payload })));
      }
    },
  };
}

export async function POST(req: Request) {
  if (!tiktokConfigured()) {
    return Response.json({ ok: false, message: "TikTok no configurado." });
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: true });
  }
  const events = parseTikTokEvents(body);
  for (const event of events) {
    try {
      const org = await findOrgByTikTokId(event.businessId);
      if (!org) continue;
      await recordTikTokMessage(org.id, event);
      if (org.tiktok_bot_enabled !== true) continue;
      const sender = tiktokSender(event.conversationId);
      const ctx = {
        supabase: supabaseServer()!,
        orgId: org.id,
        orgSlug: org.slug,
        orgName: org.name,
        channel: "tiktok_dm" as const,
        senderId: event.senderUniqueId,
        text: event.text,
        sender,
      };
      // 1) ¿Es parte del flujo de reserva (o lo inicia)?
      const conv = await handleConversationalBooking(ctx);
      if (conv.handled) continue;
      // Respuesta fija del menú (ubicación, horario, precios...):
      // sin IA y sin abrir el flujo, salvo la opción 1.
      const menu = menuReply(event.text, org.name);
      if (menu && !menu.wantsBooking) {
        await sendTikTokText(event.conversationId, menu.reply).catch(
          () => undefined
        );
        continue;
      }
      if (
        detectaIntencionCita(event.text) ||
        demoReply(event.text, org.name).wantsBooking ||
        menu?.wantsBooking === true
      ) {
        const started = await startConversationalBooking(ctx);
        if (started.started) continue;
        // Sin tabla de estados (migración 013 pendiente): pase a
        // WhatsApp como antes.
      }
      // 2) Cerebro unificado para lo demás (con tope de 10 s: si la
      // IA tarda, cae a la respuesta local en vez de dejar sin
      // respuesta al paciente).
      const ai = await replyWithAIBounded(org.name, event.text);
      const demo = demoReply(event.text, org.name);
      const reply = ai?.reply ?? demo.reply;
      const wantsBooking = detectaIntencionCita(event.text) || demo.wantsBooking;
      const textToSend = wantsBooking
        ? `${reply}\n\nPara agendar, escríbenos por WhatsApp: ${buildHandoff("TikTok").url}`
        : reply;
      await sendTikTokText(event.conversationId, textToSend).catch(() => undefined);
    } catch {
      // Nunca romper el webhook: TikTok reintentaría en bucle.
    }
  }
  return Response.json({ ok: true });
}
