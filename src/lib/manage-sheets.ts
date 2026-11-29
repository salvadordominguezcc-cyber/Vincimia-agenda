// Hoja de promotores desde los links de gestión (cancelar /
// reagendar). Reutiliza /api/sheets/push (que ya valida el secreto
// y habla con el receptor de Apps Script). Solo servidor.
// Best-effort: si la hoja falla, la cancelación/reagendación en
// Vincimia NO se rompe; la respuesta lo dice.

import { siteUrl } from "./google";

export interface ManageSheetsResult {
  ok: boolean;
  message?: string;
  receiver?: unknown;
}

async function callSheetsPush(
  organizationId: string,
  secret: string,
  body: Record<string, unknown>
): Promise<ManageSheetsResult> {
  try {
    const res = await fetch(`${siteUrl()}/api/sheets/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ organization_id: organizationId, ...body }),
    });
    const json = (await res.json()) as {
      ok?: boolean;
      message?: string;
      receiver?: unknown;
    };
    if (!json.ok) {
      return { ok: false, message: json.message ?? "No se pudo escribir en la hoja." };
    }
    return { ok: true, receiver: json.receiver ?? null };
  } catch (e) {
    return { ok: false, message: String(e) };
  }
}

/** Lugar (Paciente 1 o 2) que lleva la cita en sus notas
 *  ("[patient_slot:1]"), si lo tiene. */
export function parsePatientSlot(notes: string | null): number | null {
  if (!notes) return null;
  const m = notes.match(/\[patient_slot:(\d)\]/);
  if (!m) return null;
  const n = Number(m[1]);
  return n === 1 || n === 2 ? n : null;
}

/** Limpia la fila de una cita en la hoja (cancelar / mover). */
export async function deleteSheetRow(
  organizationId: string,
  secret: string,
  input: {
    patient_name: string;
    start_date: string;
    start_time: string;
    patient_slot?: number | null;
  }
): Promise<ManageSheetsResult> {
  return callSheetsPush(organizationId, secret, {
    action: "delete",
    patient_name: input.patient_name,
    start_date: input.start_date,
    start_time: input.start_time,
    ...(input.patient_slot ? { patient_slot: input.patient_slot } : {}),
  });
}

/** Escribe una cita en la hoja (después de reagendar). */
export async function pushSheetRow(
  organizationId: string,
  secret: string,
  appointmentId: string
): Promise<ManageSheetsResult> {
  return callSheetsPush(organizationId, secret, {
    appointment_id: appointmentId,
  });
}
