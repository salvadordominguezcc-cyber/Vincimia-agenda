// Link de gestión de citas (cancelar / reagendar) — token por cita.
// Solo vive en rutas /api/* (service_role). Nada de esto se importa
// en el navegador: la clave es el secreto de la organización
// (excel_webhook_secret), que nunca sale del servidor.
//
// El token es un HMAC-SHA256 de appointment_id con esa clave,
// recortado a 16 caracteres hex. Sin migración de Supabase: el
// token se DERIVA del id + el secreto, no se guarda en ninguna
// columna. Quien tenga el link completo (id + token) puede gestionar
// esa cita; adivinar el token de otra cita no es factible (16 hex =
// 64 bits). Token incorrecto → 401 y no se cancela ni se mueve nada.

import type { SupabaseClient } from "@supabase/supabase-js";

export const MANAGE_TOKEN_LENGTH = 16;

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(message)
  );
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Token de gestión para una cita. */
export async function manageToken(
  appointmentId: string,
  secret: string
): Promise<string> {
  const hex = await hmacHex(secret, `vincimia-gestion:${appointmentId}`);
  return hex.slice(0, MANAGE_TOKEN_LENGTH);
}

/** Comparación en tiempo constante (sin atajos por longitud). */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** ¿Ese token es el de esa cita con ese secreto? */
export async function verifyManageToken(
  appointmentId: string,
  token: string,
  secret: string
): Promise<boolean> {
  if (!token || typeof token !== "string") return false;
  const expected = await manageToken(appointmentId, secret);
  return constantTimeEqual(token.trim(), expected);
}

/** URL pública de gestión de una cita. */
export function manageUrl(
  siteUrl: string,
  appointmentId: string,
  token: string
): string {
  return `${siteUrl.replace(/\/$/, "")}/gestionar/${appointmentId}?t=${token}`;
}

/** Secreto de la organización (excel_webhook_secret). Solo servidor. */
export async function loadOrgSecret(
  supabase: SupabaseClient,
  organizationId: string
): Promise<string | null> {
  const { data } = await supabase
    .from("organizations")
    .select("excel_webhook_secret")
    .eq("id", organizationId)
    .single();
  const secret = (data as { excel_webhook_secret?: string | null } | null)
    ?.excel_webhook_secret;
  return secret ? String(secret) : null;
}

/** URL de gestión de una cita, o null si no hay secreto. */
export async function mintManageUrl(
  supabase: SupabaseClient,
  siteUrl: string,
  appointmentId: string,
  organizationId: string
): Promise<string | null> {
  const secret = await loadOrgSecret(supabase, organizationId);
  if (!secret) return null;
  const token = await manageToken(appointmentId, secret);
  return manageUrl(siteUrl, appointmentId, token);
}
