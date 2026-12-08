// WhatsApp Flows (formulario dentro de WhatsApp, sin link) — solo
// servidor. El Flow es un formulario nativo de Meta: el paciente lo
// llena dentro de WhatsApp y las respuestas llegan al webhook como
// mensaje interactivo (nfm_reply). La definición del Flow vive en
// whatsapp-flow/flow.json; el Flow se crea y se publica en Meta con
// el token (ver whatsapp-flow/README.md) y su id se pega en
// Cloudflare como WHATSAPP_FLOW_ID.
// Sin WHATSAPP_FLOW_ID, nada de esto envía: el webhook usa el link
// de reserva de antes.

const GRAPH_API = "https://graph.facebook.com/v21.0";

/** Id del Flow publicado en Meta (se pega en Cloudflare). */
export function whatsappFlowId(): string | null {
  return process.env.WHATSAPP_FLOW_ID?.trim() || null;
}

export function whatsappFlowConfigured(): boolean {
  return Boolean(
    process.env.WHATSAPP_TOKEN &&
      process.env.WHATSAPP_PHONE_NUMBER_ID &&
      whatsappFlowId()
  );
}

/** Token único por envío: identifica la solicitud de punta a punta
 *  (llega en el nfm_reply y se guarda como [chat_key:...] en la
 *  cita, para no duplicarla si Meta reintenta). */
export function newFlowToken(fromDigits: string): string {
  const clean = fromDigits.replace(/\D/g, "").slice(-10);
  return `cb_${clean}_${Date.now().toString(36)}`;
}

/** Manda el Flow como mensaje interactivo. Solo llega si el paciente
 *  escribió en las últimas 24 horas (ventana de servicio): el bot
 *  lo manda como respuesta a su mensaje, así que la ventana está
 *  abierta. Devuelve el id del mensaje de Meta. */
export async function sendWhatsAppFlow(
  to: string,
  flowToken: string
): Promise<string> {
  const flowId = whatsappFlowId();
  if (!flowId) throw new Error("WhatsApp Flow no configurado: falta WHATSAPP_FLOW_ID.");
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID as string;
  const res = await fetch(`${GRAPH_API}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.WHATSAPP_TOKEN as string}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "interactive",
      interactive: {
        type: "flow",
        header: { type: "text", text: "Dentiplus Mexicali" },
        body: {
          text: "Agenda tu cita aquí mismo, sin salir de WhatsApp. Solo te pedimos tu nombre, el tratamiento, el día y la hora.",
        },
        footer: { text: "Valoración gratis · Promociones de bienvenida" },
        action: {
          name: "flow",
          parameters: {
            flow_message_version: "3",
            flow_id: flowId,
            flow_cta: "Agendar cita",
            flow_action: "navigate",
            flow_token: flowToken,
            flow_action_payload: { screen: "DATOS", data: {} },
          },
        },
      },
    }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    messages?: { id: string }[];
    error?: { message?: string };
  };
  if (!res.ok || !json.messages?.[0]?.id) {
    throw new Error(
      json.error?.message ?? `WhatsApp Cloud API: HTTP ${res.status}`
    );
  }
  return json.messages[0].id;
}
