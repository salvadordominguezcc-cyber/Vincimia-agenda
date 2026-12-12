// Resumen con IA y sugerencia de respuesta para una conversación.
// POST /api/inbox/ai  { organization_id, conversation_id, action }
// Authorization: Bearer <excel_webhook_secret de la organización>
// action: summary | suggest
// Usa la misma cadena de IA del bot (Groq, luego DeepSeek). Si no hay
// llaves en Cloudflare o la IA falla, responde con una versión local
// (modo "local") y lo dice en el campo modo: nunca devuelve error
// por eso. El resumen de IA se guarda en conversations.ai_summary
// cuando la columna existe (migración 014); si no, se ignora.

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import { aiChatWithPrompt, aiConfigured } from "@/lib/unified-bot";

const SUMMARY_SYSTEM =
  "Eres la recepcionista de Dentiplus Mexicali - Clínica Dental. Resume esta conversación de WhatsApp en máximo 2 frases en español: qué quiere el paciente, en qué quedó la conversación y qué falta por hacer. No inventes datos que no estén en la conversación. No incluyas el número de teléfono.";

const SUGGEST_SYSTEM =
  "Eres la recepcionista de Dentiplus Mexicali - Clínica Dental. Sugiere UNA respuesta corta en español (máximo 2 frases) al último mensaje del paciente. Usa solo estos precios de bienvenida: valoración gratis, limpieza $250, limpieza profunda $350, resina chica $250, reconstrucción de muela $400, brackets $400 al mes. Para cualquier otro tratamiento no inventes precio: di que pregunte por su precio. Dirección: Plaza Pepys, Calzada Independencia y Blvd. López Mateos, segundo piso, local 5. Horario: lunes a sábado de 9:00 a 18:00. No inventes doctores ni horarios.";

function localSummary(messages: { sender: string; text: string }[], patientName: string): string {
  const patientMsgs = messages.filter((m) => m.sender === "paciente");
  const last = messages[messages.length - 1];
  const lastPatient = patientMsgs[patientMsgs.length - 1];
  return [
    `${patientName} escribió ${patientMsgs.length} mensaje${patientMsgs.length === 1 ? "" : "s"} en esta conversación.`,
    lastPatient ? `Último mensaje del paciente: "${lastPatient.text.slice(0, 120)}"` : "Aún no hay mensajes del paciente.",
    last && last.sender !== "paciente" ? "La última respuesta fue del equipo." : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function localSuggest(lastPatientText: string): string {
  const t = lastPatientText.toLowerCase();
  if (/precio|cuesta|cuánto|cuanto|costo/.test(t)) {
    return "Claro, estos son los precios de bienvenida: valoración gratis, limpieza $250, limpieza profunda $350, resina chica $250, reconstrucción $400 y brackets $400 al mes. ¿Cuál te interesa?";
  }
  if (/ubicaci|direcci|d[oó]nde|donde est|como llego|cómo llego/.test(t)) {
    return "Estamos en Plaza Pepys, Calzada Independencia y Blvd. López Mateos, segundo piso, local 5. Lunes a sábado de 9:00 a 18:00. ¿Te ayudo a agendar?";
  }
  if (/agendar|cita|apartar|reservar|quiero ir|me interesa/.test(t)) {
    return "¡Claro! Para agendarte necesito tu nombre y el tratamiento. ¿Qué día te viene mejor?";
  }
  if (/horario|hora|abren|cierran/.test(t)) {
    return "Atendemos de lunes a sábado de 9:00 a 18:00. ¿Te agendo en algún horario?";
  }
  if (/gracias/.test(t)) {
    return "¡Con gusto! Quedamos al pendiente. ¿Te ayudo con algo más?";
  }
  return "¡Hola! Gracias por escribir a Dentiplus Mexicali. ¿En qué te puedo ayudar?";
}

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
  const conversationId = String(body.conversation_id ?? "");
  const action = String(body.action ?? "");
  const secret = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!organizationId || !conversationId || !action || !secret) {
    return Response.json(
      { ok: false, message: "Faltan organization_id, conversation_id, action o el secreto Bearer." },
      { status: 400 }
    );
  }
  if (action !== "summary" && action !== "suggest") {
    return Response.json({ ok: false, message: "Acción no válida." }, { status: 400 });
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
  const { data: conv } = await supabase
    .from("conversations")
    .select("id, contact_name")
    .eq("id", conversationId)
    .eq("organization_id", organizationId)
    .single();
  if (!conv) {
    return Response.json({ ok: false, message: "Esa conversación no existe en la nube." }, { status: 404 });
  }
  const { data: msgRows } = await supabase
    .from("inbox_messages")
    .select("sender, text, created_at")
    .eq("conversation_id", conversationId)
    .eq("is_draft", false)
    .order("created_at", { ascending: true })
    .limit(30);
  const messages = ((msgRows ?? []) as { sender: string; text: string }[]).map((m) => ({
    sender: m.sender,
    text: m.text,
  }));
  if (messages.length === 0) {
    return Response.json({
      ok: true,
      modo: "local",
      result:
        action === "summary"
          ? "Aún no hay mensajes en esta conversación."
          : "¡Hola! Gracias por escribir a Dentiplus Mexicali. ¿En qué te puedo ayudar?",
    });
  }
  const transcript = messages
    .map((m) => `${m.sender === "paciente" ? "Paciente" : m.sender === "bot" ? "Bot" : "Equipo"}: ${m.text}`)
    .join("\n");
  const lastPatient = [...messages].reverse().find((m) => m.sender === "paciente");

  if (action === "summary") {
    if (aiConfigured()) {
      const ai = await aiChatWithPrompt(
        SUMMARY_SYSTEM,
        `Conversación con ${conv.contact_name}:\n${transcript}`
      );
      if (ai) {
        // Guardar el resumen (best-effort; sin la 014 no hay columna).
        await supabase
          .from("conversations")
          .update({ ai_summary: ai.reply })
          .eq("id", conversationId)
          .eq("organization_id", organizationId);
        return Response.json({ ok: true, modo: ai.modo, result: ai.reply });
      }
    }
    return Response.json({
      ok: true,
      modo: "local",
      result: localSummary(messages, String(conv.contact_name)),
    });
  }

  // suggest
  if (aiConfigured() && lastPatient) {
    const ai = await aiChatWithPrompt(
      SUGGEST_SYSTEM,
      `Conversación con ${conv.contact_name}:\n${transcript}\n\nÚltimo mensaje del paciente: ${lastPatient.text}`
    );
    if (ai) return Response.json({ ok: true, modo: ai.modo, result: ai.reply });
  }
  return Response.json({
    ok: true,
    modo: "local",
    result: localSuggest(lastPatient?.text ?? ""),
  });
}
