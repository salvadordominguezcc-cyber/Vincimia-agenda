// Cancelar una cita desde su link de gestión.
// POST /api/appointments/cancel-public  { id, t }
// Verifica el token (HMAC del id con el secreto de la org), pone
// status=cancelled (la cita queda en registro, pero cancelled NO
// bloquea: el espacio queda libre), borra el evento de Google si
// existe (best-effort) y limpia la fila de la hoja (best-effort).
// Si Google o la hoja fallan, la cancelación en Vincimia NO se
// rompe: la respuesta lo dice. Idempotente: si ya estaba cancelada,
// responde ok sin hacer nada. Solo la usa la página pública
// /gestionar/[id] (doble confirmación en la UI).

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import { clinicDateOf, clinicTimeOf } from "@/lib/clinic-time";
import {
  loadAppointmentFull,
  loadOrg,
  pushAppointmentToGoogle,
} from "@/lib/server-appointments";
import { loadOrgSecret, verifyManageToken } from "@/lib/manage-token";
import { deleteSheetRow, parsePatientSlot } from "@/lib/manage-sheets";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  const id = String(body.id ?? "");
  const token = String(body.t ?? "");
  if (!id || !UUID_RE.test(id) || !token) {
    return Response.json({ ok: false, message: "Link no válido." }, { status: 401 });
  }
  const { data: row } = await supabase
    .from("appointments")
    .select("id, organization_id, status")
    .eq("id", id)
    .single();
  if (!row) {
    return Response.json({ ok: false, message: "Esa cita no existe." }, { status: 404 });
  }
  const organizationId = (row as { organization_id: string }).organization_id;
  const secret = await loadOrgSecret(supabase, organizationId);
  if (!secret) {
    return Response.json(
      { ok: false, message: "La organización no tiene secreto configurado." },
      { status: 503 }
    );
  }
  if (!(await verifyManageToken(id, token, secret))) {
    return Response.json({ ok: false, message: "Link no válido." }, { status: 401 });
  }
  const appt = await loadAppointmentFull(supabase, organizationId, id);
  if (!appt) {
    return Response.json({ ok: false, message: "Esa cita no existe." }, { status: 404 });
  }
  if (appt.status === "cancelled") {
    return Response.json({
      ok: true,
      already: true,
      message: "Esta cita ya estaba cancelada.",
    });
  }
  if (appt.status === "completed") {
    return Response.json(
      { ok: false, message: "Esta cita ya se atendió, no se puede cancelar." },
      { status: 409 }
    );
  }

  // Datos de la hoja ANTES de cancelar (la fila se limpia después).
  const oldStart = appt.start_time;
  const patientSlot = parsePatientSlot(appt.notes);

  // 1. Cancelar en la nube (cancelled no bloquea: libera el espacio).
  const { error: updateError } = await supabase
    .from("appointments")
    .update({ status: "cancelled" })
    .eq("id", id)
    .eq("organization_id", organizationId);
  if (updateError) {
    return Response.json({ ok: false, message: updateError.message }, { status: 500 });
  }
  const cancelled = await loadAppointmentFull(supabase, organizationId, id);

  // 2. Borrar el evento de Google si existe (best-effort: cancelar
  //    sigue borrando el evento aunque las confirmaciones estén
  //    apagadas, como lo hace el panel).
  let google: { done: boolean; reason?: string } = {
    done: false,
    reason: "Sin evento de Google.",
  };
  const org = await loadOrg(supabase, organizationId);
  if (org && cancelled) {
    const r = await pushAppointmentToGoogle(supabase, org, cancelled);
    google = r.done
      ? { done: true }
      : { done: false, reason: r.reason };
  }

  // 3. Limpiar la fila de la hoja (best-effort).
  const sheet = await deleteSheetRow(organizationId, secret, {
    patient_name: appt.contactName,
    start_date: clinicDateOf(oldStart),
    start_time: clinicTimeOf(oldStart),
    patient_slot: patientSlot,
  });

  return Response.json({
    ok: true,
    message: "Cita cancelada. El espacio quedó libre.",
    google,
    sheet: sheet.ok ? { ok: true } : { ok: false, message: sheet.message },
  });
}
