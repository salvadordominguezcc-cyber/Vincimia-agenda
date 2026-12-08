// Estado de la reserva por chat (sin link), sin exponer secretos.
// GET /api/chat-booking/status
// Dice qué canales están listos para agendar dentro del chat y qué
// falta en cada uno. Sirve para verificar el despliegue.

export const runtime = "edge";

import { whatsappFlowConfigured, whatsappFlowId } from "@/lib/whatsapp-flow";
import { metaConfigured } from "@/lib/meta-channels";
import { tiktokConfigured } from "@/lib/tiktok";

export async function GET() {
  const flow = whatsappFlowConfigured();
  const messenger = metaConfigured("facebook");
  const instagram = metaConfigured("instagram");
  const tiktok = tiktokConfigured();
  return Response.json({
    ok: true,
    whatsapp_flow: {
      listo: flow,
      flow_id_configurado: Boolean(whatsappFlowId()),
      mensaje: flow
        ? "Flow de WhatsApp listo: el bot manda el formulario dentro del chat."
        : "Falta WHATSAPP_FLOW_ID en Cloudflare (y crear/publicar el Flow en Meta). Sin él, el bot sigue mandando el link de reserva.",
    },
    messenger_webview: {
      listo: messenger,
      mensaje: messenger
        ? "Messenger conectado: el bot manda el formulario dentro del chat."
        : "Falta META_PAGE_ACCESS_TOKEN y META_VERIFY_TOKEN en Cloudflare, la migración 009 y el registro de la página en la base.",
    },
    instagram_dm: {
      listo: instagram,
      mensaje: instagram
        ? "Instagram conectado: el bot pregunta tratamiento, día y hora con botones."
        : "Falta META_INSTAGRAM_TOKEN y META_VERIFY_TOKEN en Cloudflare, la migración 009 y el registro de la cuenta en la base.",
    },
    tiktok_dm: {
      listo: tiktok,
      mensaje: tiktok
        ? "TikTok conectado: el bot pregunta tratamiento, día y hora con tarjetas Q&A."
        : "Falta TIKTOK_ACCESS_TOKEN y TIKTOK_BUSINESS_ID en Cloudflare, la migración 013 y la autorización de Business Messaging por TikTok.",
    },
  });
}
