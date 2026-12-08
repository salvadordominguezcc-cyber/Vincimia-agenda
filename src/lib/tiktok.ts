// TikTok Business Messaging (API oficial) — solo servidor.
// El negocio solo puede contestar a quien le escribió primero
// (hasta 10 mensajes en 48 h si no son seguidores mutuos).
// Envía texto y tarjetas Q&A con botones: al tocar un botón, TikTok
// manda el texto del botón como respuesta del usuario, así que el
// flujo conversacional funciona con el mismo estado que Instagram.
// Acceso: cuenta TikTok Business con Advanced Access / verificada +
// revisión de seguridad de datos de TikTok (puede tardar semanas) +
// permiso Business Messaging en la app de TikTok for Developers.
// Sin TIKTOK_ACCESS_TOKEN / TIKTOK_BUSINESS_ID, nada envía: el
// webhook responde 200 sin contestar. Los tokens NUNCA se guardan
// en la base de datos: viven en Cloudflare.
// Docs: business-api.tiktok.com (Business Messaging API v1.3).

const TIKTOK_API = "https://business-api.tiktok.com/open_api/v1.3";

/** open_id de la cuenta TikTok del negocio (business_id). */
export function tiktokBusinessId(): string | null {
  return process.env.TIKTOK_BUSINESS_ID?.trim() || null;
}

export function tiktokConfigured(): boolean {
  return Boolean(
    process.env.TIKTOK_ACCESS_TOKEN && tiktokBusinessId()
  );
}

/** Por qué TikTok está pendiente, en palabras normales. */
export function tiktokPendingReason(): string {
  return (
    "TikTok no configurado: falta TIKTOK_ACCESS_TOKEN y " +
    "TIKTOK_BUSINESS_ID en Cloudflare, y la cuenta debe tener " +
    "Business Messaging autorizado por TikTok (revisión de seguridad)."
  );
}

interface TikTokSendResponse {
  code?: number;
  message?: string;
  data?: unknown;
}

async function tiktokPost(
  path: string,
  body: Record<string, unknown>
): Promise<void> {
  const token = process.env.TIKTOK_ACCESS_TOKEN as string;
  const res = await fetch(`${TIKTOK_API}${path}`, {
    method: "POST",
    headers: {
      "Access-Token": token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as TikTokSendResponse;
  if (!res.ok || json.code !== 0) {
    throw new Error(
      json.message ?? `TikTok Business API: HTTP ${res.status}`
    );
  }
}

/** Mensaje de texto a una conversación. */
export async function sendTikTokText(
  conversationId: string,
  text: string
): Promise<void> {
  const businessId = tiktokBusinessId();
  if (!businessId) throw new Error(tiktokPendingReason());
  await tiktokPost("/business/message/send/", {
    business_id: businessId,
    recipient_type: "CONVERSATION",
    recipient: { conversation_id: conversationId },
    message_type: "TEXT",
    text: { body: text },
  });
}

/** Tarjeta Q&A con botones (el equivalente a las respuestas rápidas
 *  de Meta). Cada botón tiene id propio; al tocarlo, TikTok manda
 *  el texto del botón como mensaje del usuario. */
export async function sendTikTokQA(
  conversationId: string,
  question: string,
  buttons: { text: string; id: string }[]
): Promise<void> {
  const businessId = tiktokBusinessId();
  if (!businessId) throw new Error(tiktokPendingReason());
  await tiktokPost("/business/message/send/", {
    business_id: businessId,
    recipient_type: "CONVERSATION",
    recipient: { conversation_id: conversationId },
    message_type: "TEMPLATE",
    template: {
      type: "QA_BUTTON_CARD",
      elements: [
        {
          title: question,
          buttons: buttons.map((b) => ({
            text: b.text,
            type: "REPLY",
            id: b.id,
          })),
        },
      ],
    },
  });
}

// ---------------------------------------------------------------------------
// Lectura de eventos entrantes (webhook de TikTok)
// ---------------------------------------------------------------------------

export interface TikTokIncomingEvent {
  /** business_id (user_openid del evento). */
  businessId: string;
  /** Id de la conversación: es el destinatario al contestar. */
  conversationId: string;
  /** Id único del usuario que escribe (unique_identifier). */
  senderUniqueId: string;
  /** Texto del mensaje. */
  text: string;
  /** Id del mensaje en TikTok. */
  messageId: string | null;
}

interface TikTokContent {
  from?: string;
  to?: string;
  unique_identifier?: string;
  from_user?: { id?: string; role?: string };
  to_user?: { id?: string; role?: string };
  conversation_id?: string;
  message_id?: string;
  type?: string;
  text?: { body?: string };
}

/** Saca los mensajes de texto de un evento im_receive_msg. El campo
 *  `content` viene como cadena JSON. Solo cuentan los mensajes del
 *  usuario (from_user.role = personal_account); los que manda el
 *  negocio (im_send_msg) se ignoran. */
export function parseTikTokEvents(
  body: Record<string, unknown>
): TikTokIncomingEvent[] {
  const out: TikTokIncomingEvent[] = [];
  if (body.event !== "im_receive_msg") return out;
  const businessId = String(body.user_openid ?? "");
  if (!businessId) return out;
  let content: TikTokContent;
  try {
    content =
      typeof body.content === "string"
        ? (JSON.parse(body.content) as TikTokContent)
        : (body.content as TikTokContent);
  } catch {
    return out;
  }
  if (!content || content.type !== "text") return out;
  if (content.from_user?.role !== "personal_account") return out;
  const text = content.text?.body?.trim();
  const conversationId = content.conversation_id;
  const senderUniqueId =
    content.unique_identifier ?? content.from_user?.id ?? "";
  if (!text || !conversationId || !senderUniqueId) return out;
  out.push({
    businessId,
    conversationId,
    senderUniqueId,
    text,
    messageId: content.message_id ?? null,
  });
  return out;
}
