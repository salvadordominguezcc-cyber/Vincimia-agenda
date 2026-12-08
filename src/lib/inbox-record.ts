// Registro de mensajes de WhatsApp en la bandeja de la nube (tablas
// de la migración 006: conversations + inbox_messages).
// Best-effort por diseño: si las tablas no existen todavía en la nube
// o Supabase falla, no se guarda nada y NO se rompe el webhook — el
// paciente siempre recibe su respuesta. Nunca lanza excepciones.
// La conversación se identifica por (organización, canal whatsapp,
// teléfono normalizado); el nombre es el del contacto cuando se conoce
// y si no, "WhatsApp ••1234" con los últimos 4 dígitos.

import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeStoredPhone } from "@/lib/phone";

export type InboxRecordSender = "paciente" | "bot" | "equipo";

export async function recordWhatsAppMessage(
  supabase: SupabaseClient,
  organizationId: string,
  phone: string,
  contactName: string | null,
  text: string,
  sender: InboxRecordSender,
  metaMessageId?: string | null
): Promise<boolean> {
  try {
    const normalized = normalizeStoredPhone(phone) ?? phone.replace(/\D/g, "");
    if (!normalized || !text.trim()) return false;
    const label =
      contactName?.trim() || `WhatsApp ••${normalized.slice(-4)}`;
    const { data: existing } = await supabase
      .from("conversations")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("channel", "whatsapp")
      .eq("contact_phone", normalized)
      .limit(1)
      .maybeSingle();
    let conversationId = (existing as { id?: string } | null)?.id ?? null;
    if (!conversationId) {
      const { data: created, error } = await supabase
        .from("conversations")
        .insert({
          organization_id: organizationId,
          contact_name: label,
          contact_phone: normalized,
          channel: "whatsapp",
          status: "abierta",
          last_message: text,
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
      organization_id: organizationId,
      conversation_id: conversationId,
      sender,
      text,
      meta_message_id: metaMessageId ?? null,
      is_draft: false,
    });
    return !error;
  } catch {
    return false;
  }
}
