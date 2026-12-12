// Canales de Meta: Messenger (Facebook) e Instagram — SOLO SERVIDOR.
// Nunca se importa desde un componente del navegador: aquí viven los
// tokens. Espejo del patrón de WhatsApp Fase 2 (src/lib/whatsapp.ts):
// misma app de Meta, mismos principios, otro producto.
// - Messenger: API de Messenger, token META_PAGE_ACCESS_TOKEN (token
//   de la página de Facebook). El webhook recibe object "page".
// - Instagram: API de mensajes de Instagram, token META_INSTAGRAM_TOKEN
//   (token de la página con el permiso instagram_messaging, vinculado
//   a la cuenta profesional de Instagram). El webhook recibe object
//   "instagram". Los dos envían por POST /me/messages de Graph API.
// - La verificación de los dos webhooks usa la misma palabra secreta
//   META_VERIFY_TOKEN (se pega igual en Meta y en Cloudflare).
// Sin token, nada se envía: las rutas responden 503/200 explicando
// qué falta, y Conectores dice Pendiente y por qué. Los tokens NUNCA
// se guardan en la base de datos: viven en Cloudflare como variables
// de entorno (ver .env.example y FASE2_SETUP.md).
//
// Valor del canal en el código y en la base de datos:
// "facebook" = Messenger de la fanpage; "instagram" = Instagram.
// No se inventa un valor "messenger" nuevo para no romper los datos
// y las reglas CHECK que ya existen.
//
// El bot que contesta es el bot UNIFICADO (decisión 2026-11-26: un
// solo bot, sin promotores virtuales; solo importa el canal). Su
// cerebro es src/lib/unified-bot.ts (Groq primero, luego DeepSeek, con
// respaldo demo marcado "sin conexión a la IA"). El pase a WhatsApp
// único (+52 663 328 0701) no cambia: cuando el paciente quiere
// agendar, el bot le pasa el link wa.me.

import { supabaseServer } from "./supabase";
import {
  buildHandoff,
  demoReply,
  detectaIntencionCita,
  menuReply,
  replyWithAIBounded,
} from "./unified-bot";
import {
  handleConversationalBooking,
  startConversationalBooking,
  type ConvSender,
} from "./chat-booking-conv";

export const GRAPH_API = "https://graph.facebook.com/v21.0";

/** Canales de Meta con webhook propio. */
export type MetaChannel = "facebook" | "instagram";

export const META_CHANNEL_LABEL: Record<MetaChannel, string> = {
  facebook: "Messenger",
  instagram: "Instagram",
};

/** Token de la página (Messenger) o de Instagram, según el canal. */
export function metaToken(channel: MetaChannel): string | null {
  return channel === "facebook"
    ? (process.env.META_PAGE_ACCESS_TOKEN?.trim() ?? null) || null
    : (process.env.META_INSTAGRAM_TOKEN?.trim() ?? null) || null;
}

export function metaConfigured(channel: MetaChannel): boolean {
  return Boolean(metaToken(channel));
}

/** Palabra secreta compartida para verificar los dos webhooks. */
export function metaVerifyToken(): string | null {
  return process.env.META_VERIFY_TOKEN?.trim() || null;
}

/** Por qué un canal está pendiente, en palabras normales. */
export function metaPendingReason(channel: MetaChannel): string {
  const tokenName =
    channel === "facebook" ? "META_PAGE_ACCESS_TOKEN" : "META_INSTAGRAM_TOKEN";
  return (
    `${META_CHANNEL_LABEL[channel]} no configurado: falta ${tokenName} ` +
    `y META_VERIFY_TOKEN en Cloudflare (ver FASE2_SETUP.md).`
  );
}

/** Estado real de los dos canales, sin exponer ningún token. */
export function metaStatus(): Record<
  MetaChannel,
  { configured: boolean; message: string }
> {
  return {
    facebook: {
      configured: metaConfigured("facebook"),
      message: metaConfigured("facebook")
        ? "Messenger configurado en el servidor. Falta autorizar la página en Meta y verificar el webhook."
        : metaPendingReason("facebook"),
    },
    instagram: {
      configured: metaConfigured("instagram"),
      message: metaConfigured("instagram")
        ? "Instagram configurado en el servidor. Falta autorizar la cuenta en Meta y verificar el webhook."
        : metaPendingReason("instagram"),
    },
  };
}

// ---------------------------------------------------------------------------
// Verificación del webhook (GET de Meta)
// ---------------------------------------------------------------------------

/** Responde al reto de verificación de Meta. 403 si el token no coincide. */
export function verifyMetaWebhook(req: Request): Response {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge") ?? "";
  const expected = metaVerifyToken();
  if (mode === "subscribe" && expected && token === expected) {
    return new Response(challenge, { status: 200 });
  }
  return Response.json(
    { ok: false, message: "Token de verificación incorrecto." },
    { status: 403 }
  );
}

// ---------------------------------------------------------------------------
// Lectura de eventos entrantes (POST de Meta)
// ---------------------------------------------------------------------------

export interface MetaIncomingEvent {
  /** PSID (Messenger) o IGSID (Instagram) de quien escribe. */
  senderId: string;
  /** Texto del mensaje, o el payload del botón (postback). */
  text: string;
  /** Id del mensaje en Meta (para guardarlo en inbox_messages). */
  mid: string | null;
}

interface MessagingEntry {
  sender?: { id?: string };
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    quick_reply?: { payload?: string };
  };
  postback?: { payload?: string };
}

/** Saca los mensajes de texto de una entrada de webhook de Messenger
 *  o Instagram (entry.messaging). Ignora los ecos de nuestros propios
 *  mensajes y los adjuntos sin texto. Un postback (botón "Empezar")
 *  se trata como un "Hola". Una respuesta rápida (quick reply) llega
 *  como texto con su payload: el payload manda, porque es lo que
 *  identifica el botón del flujo de reserva (BK|...). */
export function parseMetaMessagingEvents(
  entry: Record<string, unknown>
): MetaIncomingEvent[] {
  const out: MetaIncomingEvent[] = [];
  const messaging = ((entry as { messaging?: unknown[] }).messaging ??
    []) as MessagingEntry[];
  for (const ev of messaging) {
    const senderId = ev.sender?.id;
    if (!senderId) continue;
    if (ev.message?.is_echo) continue;
    const text =
      ev.message?.quick_reply?.payload?.trim() ||
      ev.message?.text?.trim() ||
      (ev.postback?.payload === "GET_STARTED"
        ? "Hola"
        : ev.postback?.payload?.trim()) ||
      "";
    if (!text) continue;
    out.push({ senderId, text, mid: ev.message?.mid ?? null });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Envío por Graph API (POST /me/messages)
// ---------------------------------------------------------------------------

interface GraphSendResponse {
  message_id?: string;
  error?: { message?: string; code?: number };
}

async function graphSendRaw(
  channel: MetaChannel,
  body: Record<string, unknown>
): Promise<string> {
  const token = metaToken(channel);
  if (!token) throw new Error(metaPendingReason(channel));
  const res = await fetch(`${GRAPH_API}/me/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as GraphSendResponse;
  if (!res.ok || !json.message_id) {
    throw new Error(
      json.error?.message ??
        `${META_CHANNEL_LABEL[channel]}: HTTP ${res.status}`
    );
  }
  return json.message_id;
}

/** Mensaje de texto libre por Graph API (POST /me/messages). */
export async function graphSend(
  channel: MetaChannel,
  recipientId: string,
  text: string
): Promise<string> {
  return graphSendRaw(channel, {
    recipient: { id: recipientId },
    message: { text },
  });
}

/** Mensaje con respuestas rápidas (botones). Los títulos no pueden
 *  pasar de 20 caracteres en Meta; el payload identifica el botón
 *  (flujo de reserva: BK|...). */
export async function graphSendQuickReplies(
  channel: MetaChannel,
  recipientId: string,
  text: string,
  replies: { title: string; payload: string }[]
): Promise<string> {
  return graphSendRaw(channel, {
    recipient: { id: recipientId },
    message: {
      text,
      quick_replies: replies.map((r) => ({
        content_type: "text",
        title: r.title.slice(0, 20),
        payload: r.payload,
      })),
    },
  });
}

/** Mensaje con botón que abre una página web dentro de Messenger
 *  (webview): el formulario de reserva. No usa messenger_extensions
 *  (no exige dominio en lista blanca): la página se abre en el
 *  navegador dentro de Messenger y el paciente la cierra al terminar. */
export async function graphSendWebviewButton(
  channel: MetaChannel,
  recipientId: string,
  text: string,
  buttonTitle: string,
  url: string
): Promise<string> {
  return graphSendRaw(channel, {
    recipient: { id: recipientId },
    message: {
      attachment: {
        type: "template",
        payload: {
          template_type: "button",
          text,
          buttons: [
            {
              type: "web_url",
              url,
              title: buttonTitle.slice(0, 20),
              webview_height_ratio: "tall",
            },
          ],
        },
      },
    },
  });
}

/** URL pública del sitio (para el webview de reserva). */
export function siteUrl(): string {
  return (
    process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") ||
    "https://vincimia-agenda.pages.dev"
  );
}

// ---------------------------------------------------------------------------
// Respuesta automática con el bot unificado del canal
// ---------------------------------------------------------------------------

interface OrgMetaRow {
  id: string;
  name: string;
  slug: string;
  messenger_bot_enabled?: boolean;
  instagram_bot_enabled?: boolean;
}

export interface MetaHandleResult {
  ok: boolean;
  /** El mensaje quedó guardado en la bandeja (si las tablas existen). */
  recorded: boolean;
  /** El bot contestó por el canal. */
  replied: boolean;
  /** "ia-groq" | "ia-deepseek" | "demo" cuando se contestó. */
  modo?: "ia-groq" | "ia-deepseek" | "ia-gemini" | "demo";
  reason: string;
}

/** Busca la organización por el id de su página (Messenger) o de su
 *  cuenta de Instagram. Sin la migración 009 las columnas no existen
 *  y la consulta falla: se devuelve null sin romper el webhook. */
export async function findOrgByMetaId(
  channel: MetaChannel,
  pageId: string
): Promise<OrgMetaRow | null> {
  const supabase = supabaseServer();
  if (!supabase) return null;
  try {
    const column =
      channel === "facebook" ? "meta_page_id" : "meta_instagram_id";
    const { data, error } = await supabase
      .from("organizations")
      .select("id, name, slug, messenger_bot_enabled, instagram_bot_enabled")
      .eq(column, pageId)
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return data as OrgMetaRow;
  } catch {
    return null;
  }
}

/** Guarda el mensaje que llegó en la bandeja (tablas de la migración
 *  006). Si las tablas no existen todavía, no se guarda nada y no se
 *  rompe nada: el webhook sigue contestando. `opts.sender` permite
 *  guardar también lo que el bot contestó ("bot"); `opts.contactName`
 *  pone el nombre real cuando se conoce (comentarios), si no, queda
 *  "Messenger ••1234" como antes. */
export async function recordInboxMessage(
  orgId: string,
  channel: MetaChannel,
  senderId: string,
  text: string,
  mid: string | null,
  opts?: { sender?: "paciente" | "bot"; contactName?: string | null }
): Promise<boolean> {
  const supabase = supabaseServer();
  if (!supabase) return false;
  try {
    const label = META_CHANNEL_LABEL[channel];
    const shortId = senderId.slice(-4);
    const contactName =
      opts?.contactName?.trim() || `${label} ••${shortId}`;
    const { data: existing } = await supabase
      .from("conversations")
      .select("id")
      .eq("organization_id", orgId)
      .eq("channel", channel)
      .eq("meta_sender_id", senderId)
      .limit(1)
      .maybeSingle();
    let conversationId = (existing as { id?: string } | null)?.id ?? null;
    if (!conversationId) {
      const { data: created, error } = await supabase
        .from("conversations")
        .insert({
          organization_id: orgId,
          contact_name: contactName,
          contact_phone: null,
          channel,
          status: "abierta",
          last_message: text,
          meta_sender_id: senderId,
        })
        .select("id")
        .single();
      if (error || !created) return false;
      conversationId = (created as { id: string }).id;
    } else {
      await supabase
        .from("conversations")
        .update({ last_message: text, updated_at: new Date().toISOString() })
        .eq("id", conversationId);
    }
    const { error } = await supabase.from("inbox_messages").insert({
      organization_id: orgId,
      conversation_id: conversationId,
      sender: opts?.sender ?? "paciente",
      text,
      meta_message_id: mid,
      is_draft: false,
    });
    return !error;
  } catch {
    return false;
  }
}

/**
 * Atiende un mensaje que llegó por Messenger o Instagram.
 * 1. Resuelve el negocio por el id de la página/cuenta (migración 009).
 * 2. Guarda el mensaje en la bandeja (migración 006), si las tablas existen.
 * 3. Reserva dentro del chat (sin link): si el paciente quiere
 *    agendar, en Messenger se le manda el formulario en webview y en
 *    Instagram se inicia el flujo conversacional con botones. La cita
 *    nace pendiente; nunca se manda el link de WhatsApp para esto.
 * 4. Lo demás lo contesta el bot unificado (Groq, luego DeepSeek, luego
 *    demo marcada). Cuando el paciente quiere agendar pero el flujo
 *    no puede arrancar (falta la migración 013), la respuesta lleva
 *    el link del WhatsApp único del consultorio, como antes.
 * Sin token, sin negocio o sin bot activado, no se contesta nada:
 * se responde 200 para que Meta no reintente en bucle.
 */
export async function handleMetaIncoming(
  channel: MetaChannel,
  pageId: string,
  event: MetaIncomingEvent
): Promise<MetaHandleResult> {
  if (!metaConfigured(channel)) {
    return {
      ok: false,
      recorded: false,
      replied: false,
      reason: metaPendingReason(channel),
    };
  }
  const org = await findOrgByMetaId(channel, pageId);
  if (!org) {
    return {
      ok: false,
      recorded: false,
      replied: false,
      reason:
        `No hay un negocio con esa ${channel === "facebook" ? "página de Facebook" : "cuenta de Instagram"} ` +
        `registrada (migración 009: meta_page_id / meta_instagram_id).`,
    };
  }
  const recorded = await recordInboxMessage(
    org.id,
    channel,
    event.senderId,
    event.text,
    event.mid
  );
  const botEnabled =
    channel === "facebook"
      ? org.messenger_bot_enabled === true
      : org.instagram_bot_enabled === true;
  if (!botEnabled) {
    return {
      ok: true,
      recorded,
      replied: false,
      reason: `El bot de ${META_CHANNEL_LABEL[channel]} está apagado para este negocio. El mensaje quedó en la bandeja.`,
    };
  }
  const supabase = supabaseServer();
  // Respuestas fijas del menú (1-4, ubicación, horario): se
  // contestan sin IA y sin abrir el flujo de reserva, salvo la
  // opción 1 (valoración), que sí abre el flujo.
  const menu = menuReply(event.text, org.name);
  const wantsBooking =
    detectaIntencionCita(event.text) ||
    demoReply(event.text, org.name).wantsBooking ||
    menu?.wantsBooking === true;
  if (menu && !menu.wantsBooking) {
    try {
      await graphSend(channel, event.senderId, menu.reply);
    } catch (e) {
      return {
        ok: false,
        recorded,
        replied: false,
        reason: `${META_CHANNEL_LABEL[channel]} no pudo enviar el mensaje: ${String(e)}`,
      };
    }
    return {
      ok: true,
      recorded,
      replied: true,
      modo: "demo",
      reason: "Respuesta fija del menú (sin IA).",
    };
  }
  // --- Reserva dentro del chat (sin link) ---
  if (supabase && (wantsBooking || event.text.startsWith("BK|"))) {
    if (channel === "facebook") {
      // Messenger: formulario en webview dentro del chat.
      const url =
        `${siteUrl()}/reserva-chat?org=${encodeURIComponent(org.slug)}` +
        `&canal=messenger&sender=${encodeURIComponent(event.senderId)}`;
      try {
        await graphSendWebviewButton(
          channel,
          event.senderId,
          "Agenda tu cita aquí mismo, sin salir de Messenger. Te pedimos tu nombre, el tratamiento, el día y la hora.",
          "Agendar cita",
          url
        );
        return {
          ok: true,
          recorded,
          replied: true,
          modo: "demo",
          reason: "Formulario de reserva dentro de Messenger (webview).",
        };
      } catch (e) {
        return {
          ok: false,
          recorded,
          replied: false,
          reason: `Messenger no pudo enviar el formulario: ${String(e)}`,
        };
      }
    }
    // Instagram: flujo conversacional con botones.
    const sender: ConvSender = {
      sendText: async (text: string) => {
        await graphSend(channel, event.senderId, text);
      },
      sendQuickReplies: async (text: string, replies) => {
        await graphSendQuickReplies(
          channel,
          event.senderId,
          text,
          replies
        );
      },
    };
    const convCtx = {
      supabase,
      orgId: org.id,
      orgSlug: org.slug,
      orgName: org.name,
      channel: "instagram_dm" as const,
      senderId: event.senderId,
      text: event.text,
      sender,
    };
    const conv = await handleConversationalBooking(convCtx).catch(() => ({
      handled: false,
      tableMissing: false,
    }));
    if (conv.handled) {
      return {
        ok: true,
        recorded,
        replied: true,
        modo: "demo",
        reason: "Reserva dentro de Instagram (conversacional).",
      };
    }
    if (!conv.tableMissing) {
      const started = await startConversationalBooking(convCtx).catch(() => ({
        started: false,
      }));
      if (started.started) {
        return {
          ok: true,
          recorded,
          replied: true,
          modo: "demo",
          reason: "Reserva dentro de Instagram (conversacional).",
        };
      }
    }
    // Sin tabla de estados (migración 013 pendiente): se sigue al
    // pase a WhatsApp de antes, no se deja al paciente sin respuesta.
  }
  const ai = await replyWithAIBounded(org.name, event.text);
  const demo = demoReply(event.text, org.name);
  const reply = ai?.reply ?? demo.reply;
  const modo = ai?.modo ?? "demo";
  const treatment =
    /limpieza/i.test(event.text)
      ? "Limpieza"
      : /resina/i.test(event.text)
        ? "Resina"
        : /reconstrucci/i.test(event.text)
          ? "Reconstrucción"
          : /endodoncia/i.test(event.text)
            ? "Endodoncia"
            : null;
  // Cuando quiere agendar, la respuesta lleva el pase al WhatsApp
  // único del consultorio (sin código de promotor).
  const textToSend = wantsBooking
    ? `${reply}\n\nPara agendar, escríbenos por WhatsApp: ${buildHandoff(META_CHANNEL_LABEL[channel], { treatment }).url}`
    : reply;
  try {
    await graphSend(channel, event.senderId, textToSend);
  } catch (e) {
    return {
      ok: false,
      recorded,
      replied: false,
      reason: `${META_CHANNEL_LABEL[channel]} no pudo enviar el mensaje: ${String(e)}`,
    };
  }
  return {
    ok: true,
    recorded,
    replied: true,
    modo,
    reason: `Contestado por el bot unificado (${modo}).`,
  };
}
