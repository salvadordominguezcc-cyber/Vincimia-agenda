// Comentarios con palabra clave → DM privado (ManyChat-style) — SOLO SERVIDOR.
// Cuando alguien comenta una palabra clave en una publicación de la
// fanpage de Facebook o de Instagram, el bot unificado le contesta por
// DM privado. Lo usan las rutas de webhook de Messenger e Instagram
// (src/app/api/webhook/messenger/route.ts e instagram/route.ts): en Meta
// hay UN callback por objeto, así que los comentarios llegan a la MISMA
// URL que los mensajes (objeto "page" para Facebook, "instagram" para
// Instagram); las rutas separan messaging de changes.
//
// Reglas de Meta para la respuesta privada (verificadas nov 2026 en la
// documentación de Meta y guías de la API; si Meta las cambia, el
// envío falla con su error y NO se reintenta):
// - Facebook: POST /me/messages con recipient { comment_id } y el
//   token de la página; permiso pages_messaging + tarea MESSAGING.
// - Instagram: POST /me/messages con recipient { comment_id } y el
//   token con instagram_messaging (además instagram_manage_comments
//   para leer el comentario); la cuenta debe ser profesional y tener
//   "Allow access to messages" activado.
// - UN SOLO DM por comentario, y dentro de los 7 días de publicado
//   (en Instagram Live, solo durante el vivo). Meta lo impone: un
//   segundo intento falla con el error 10900 ("Activity already
//   replied to"). Por eso el código NO reintenta un envío fallido:
//   una respuesta perdida puede ya haber llegado, y el segundo
//   intento no existe.
// - Después del DM, más mensajes solo si la persona contesta, dentro
//   de las 24 horas que abre su respuesta. El DM lleva un link a la
//   publicación y cae en su bandeja principal o en solicitudes.
// - Instagram: tope de 750 respuestas privadas por hora y por cuenta.
//   Meta no manda webhook de los comentarios de la propia cuenta.
// - Webhooks a suscribir en Meta: Facebook objeto "page", campo
//   "feed"; Instagram objeto "instagram", campo "comments". Ver
//   FASE2_SETUP.md, sección 6.
// Sin token, sin negocio registrado o sin bot activado, no se contesta
// nada: se responde 200 para que Meta no reintente en bucle. Nunca se
// simula un envío.

import { supabaseServer } from "./supabase";
import {
  buildHandoff,
  demoReply,
  detectaIntencionCita,
  replyWithAI,
} from "./unified-bot";
import {
  findOrgByMetaId,
  GRAPH_API,
  META_CHANNEL_LABEL,
  metaToken,
  recordInboxMessage,
  type MetaChannel,
} from "./meta-channels";

// ---------------------------------------------------------------------------
// Palabras clave (por defecto). Si el comentario trae una, el bot le
// escribe por DM. Coincidencia por subcadena, sin distinguir mayúsculas
// ni acentos ("info" caza "información", "precio" caza "precios").
// Para cambiar la lista, se edita aquí y se vuelve a desplegar.
// ---------------------------------------------------------------------------

export const COMMENT_KEYWORDS: string[] = [
  "me interesa",
  "info",
  "precio",
  "agendar",
  "cita",
  "quiero",
  "valoración",
  "limpieza",
  "brackets",
  "resina",
  "ortodoncia",
];

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

/** Devuelve la palabra clave que trae el comentario, o null si no trae
 *  ninguna. */
export function detectaPalabraClave(message: string): string | null {
  const m = norm(message);
  for (const keyword of COMMENT_KEYWORDS) {
    if (m.includes(norm(keyword))) return keyword;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Lectura de eventos de comentarios (POST de Meta)
// ---------------------------------------------------------------------------

export interface MetaCommentEvent {
  /** Id del comentario: es el destinatario del DM (recipient). */
  commentId: string;
  /** Id de la publicación o del medio comentado. */
  postId: string | null;
  /** Texto del comentario. */
  text: string;
  /** Id de quien comentó (PSID en Facebook, IGSID en Instagram). */
  fromId: string;
  /** Nombre o usuario de quien comentó. */
  fromName: string;
  /** Fecha del comentario, si Meta la manda. */
  createdTime: string | null;
}

interface FacebookFeedValue {
  item?: string;
  verb?: string;
  comment_id?: string;
  post_id?: string;
  parent_id?: string;
  message?: string;
  from?: { id?: string; name?: string };
  created_time?: string;
}

/** Saca los comentarios nuevos de una entrada de webhook de Facebook
 *  (objeto "page", campo "feed"). Solo item "comment" con verb "add".
 *  Ignora los comentarios de la propia página. */
export function parseFacebookCommentEvents(
  entry: Record<string, unknown>
): MetaCommentEvent[] {
  const out: MetaCommentEvent[] = [];
  const changes = ((entry as { changes?: unknown[] }).changes ??
    []) as { field?: string; value?: FacebookFeedValue }[];
  const pageId = String((entry as { id?: unknown }).id ?? "");
  for (const change of changes) {
    if (change.field !== "feed") continue;
    const v = change.value ?? {};
    if (v.item !== "comment" || v.verb !== "add") continue;
    const commentId = v.comment_id?.trim() ?? "";
    const text = v.message?.trim() ?? "";
    const fromId = String(v.from?.id ?? "").trim();
    if (!commentId || !text || !fromId) continue;
    if (fromId === pageId) continue;
    out.push({
      commentId,
      postId: v.post_id ?? null,
      text,
      fromId,
      fromName: v.from?.name?.trim() || "",
      createdTime: v.created_time ?? null,
    });
  }
  return out;
}

interface InstagramCommentValue {
  id?: string;
  text?: string;
  media?: { id?: string };
  from?: { id?: string; username?: string };
  timestamp?: string;
}

/** Saca los comentarios nuevos de una entrada de webhook de Instagram
 *  (objeto "instagram", campo "comments"). Ignora los comentarios de
 *  la propia cuenta (Meta tampoco los manda, pero por si acaso). */
export function parseInstagramCommentEvents(
  entry: Record<string, unknown>
): MetaCommentEvent[] {
  const out: MetaCommentEvent[] = [];
  const changes = ((entry as { changes?: unknown[] }).changes ??
    []) as { field?: string; value?: InstagramCommentValue }[];
  const igId = String((entry as { id?: unknown }).id ?? "");
  for (const change of changes) {
    if (change.field !== "comments") continue;
    const v = change.value ?? {};
    const commentId = v.id?.trim() ?? "";
    const text = v.text?.trim() ?? "";
    const fromId = String(v.from?.id ?? "").trim();
    if (!commentId || !text || !fromId) continue;
    if (fromId === igId) continue;
    out.push({
      commentId,
      postId: v.media?.id ?? null,
      text,
      fromId,
      fromName: v.from?.username?.trim() || "",
      createdTime: v.timestamp ?? null,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Envío de la respuesta privada por Graph API
// ---------------------------------------------------------------------------

interface GraphSendResponse {
  message_id?: string;
  error?: { message?: string; code?: number };
}

/** Manda UN DM privado al autor del comentario (recipient
 *  { comment_id }). Es el único envío por comentario que Meta permite:
 *  si ya se contestó, Meta responde 10900 y no hay segundo intento. */
async function sendPrivateReply(
  channel: MetaChannel,
  commentId: string,
  text: string
): Promise<string> {
  const token = metaToken(channel);
  if (!token) throw new Error("Sin token de Meta para este canal.");
  const res = await fetch(`${GRAPH_API}/me/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      recipient: { comment_id: commentId },
      message: { text },
    }),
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

// ---------------------------------------------------------------------------
// Atención de un comentario
// ---------------------------------------------------------------------------

export interface MetaCommentResult {
  ok: boolean;
  /** El comentario quedó guardado en la bandeja (si las tablas existen). */
  recorded: boolean;
  /** Se envió el DM privado. */
  replied: boolean;
  /** "ia-groq" | "ia-deepseek" | "demo" cuando se contestó. */
  modo?: "ia-groq" | "ia-deepseek" | "ia-gemini" | "demo";
  reason: string;
}

/** ¿Este comentario ya quedó en la bandeja? Meta reintenta el webhook
 *  si no ve el 200 a tiempo: con esta marca no se contesta dos veces
 *  el mismo comentario. Si las tablas no existen, se contesta igual y
 *  Meta impone su propio límite (10900). */
async function hasProcessedComment(
  orgId: string,
  commentId: string
): Promise<boolean> {
  const supabase = supabaseServer();
  if (!supabase) return false;
  try {
    const { data } = await supabase
      .from("inbox_messages")
      .select("id")
      .eq("organization_id", orgId)
      .eq("meta_message_id", commentId)
      .limit(1)
      .maybeSingle();
    return Boolean(data);
  } catch {
    return false;
  }
}

/**
 * Atiende un comentario con palabra clave en Facebook o Instagram.
 * 1. Resuelve el negocio por el id de la página/cuenta (migración 009).
 * 2. Si el comentario ya se procesó, no se hace nada (un solo DM).
 * 3. Guarda el comentario en la bandeja (migración 006), si las
 *    tablas existen.
 * 4. Si el bot unificado del canal está activado y el comentario trae
 *    una palabra clave, contesta por DM privado con el cerebro
 *    unificado (Groq, luego DeepSeek, luego demo marcada). Cuando el
 *    paciente quiere agendar, la respuesta lleva el link del
 *    WhatsApp único del consultorio.
 * Sin token, sin negocio, sin bot activado o sin palabra clave, no se
 * contesta nada: se responde 200 para que Meta no reintente en bucle.
 */
export async function handleMetaComment(
  channel: MetaChannel,
  pageId: string,
  event: MetaCommentEvent
): Promise<MetaCommentResult> {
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
  if (await hasProcessedComment(org.id, event.commentId)) {
    return {
      ok: true,
      recorded: false,
      replied: false,
      reason: "Comentario ya procesado (un solo DM por comentario).",
    };
  }
  const recorded = await recordInboxMessage(
    org.id,
    channel,
    event.fromId,
    event.text,
    event.commentId,
    { contactName: event.fromName || null }
  );
  const label = META_CHANNEL_LABEL[channel];
  const botEnabled =
    channel === "facebook"
      ? org.messenger_bot_enabled === true
      : org.instagram_bot_enabled === true;
  if (!botEnabled) {
    return {
      ok: true,
      recorded,
      replied: false,
      reason: `El bot de ${label} está apagado para este negocio. El comentario quedó en la bandeja.`,
    };
  }
  const keyword = detectaPalabraClave(event.text);
  if (!keyword) {
    return {
      ok: true,
      recorded,
      replied: false,
      reason: "El comentario no trae palabra clave. Quedó en la bandeja.",
    };
  }
  const ai = await replyWithAI(org.name, event.text);
  const demo = demoReply(event.text, org.name);
  const reply = ai?.reply ?? demo.reply;
  const modo = ai?.modo ?? "demo";
  const wantsBooking =
    detectaIntencionCita(event.text) || demo.wantsBooking;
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
    ? `${reply}\n\nPara agendar, escríbenos por WhatsApp: ${buildHandoff(label, { treatment }).url}`
    : reply;
  let messageId: string;
  try {
    messageId = await sendPrivateReply(channel, event.commentId, textToSend);
  } catch (e) {
    return {
      ok: false,
      recorded,
      replied: false,
      modo,
      reason: `${label} no pudo enviar el DM: ${String(e)}`,
    };
  }
  await recordInboxMessage(org.id, channel, event.fromId, textToSend, messageId, {
    sender: "bot",
    contactName: event.fromName || null,
  });
  return {
    ok: true,
    recorded,
    replied: true,
    modo,
    reason: `DM enviado por palabra clave "${keyword}" (${modo}).`,
  };
}
