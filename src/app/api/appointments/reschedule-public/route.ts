// Reagendar una cita desde su link de gestión.
// POST /api/appointments/reschedule-public  { id, t, startISO }
// startISO = "YYYY-MM-DDTHH:MM:00" en hora de la clínica.
// Verifica el token, revisa disponibilidad con la misma regla del
// link y la voz (Paciente 1 y 2, descanso 13:00–14:00, última cita
// 12:00/17:00, solo horas futuras), actualiza la nube, mueve el
// evento de Google (mismo event id) y mueve la fila de la hoja
// (borra la vieja, escribe la nueva; best-effort). Los datos de la
// cita (paciente, tratamiento, doctor) se reutilizan: solo cambian
// fecha y hora. Solo la usa la página pública /gestionar/[id].

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import {
  attachClinicOffset,
  clinicDateOf,
  clinicTimeOf,
  clinicWallISO,
} from "@/lib/clinic-time";
import {
  loadAppointmentFull,
  loadOrg,
  pushAppointmentToGoogle,
} from "@/lib/server-appointments";
import {
  checkVoiceSlot,
  listBlockingForDay,
} from "@/lib/server-voice";
import { loadOrgSecret, verifyManageToken } from "@/lib/manage-token";
import {
  deleteSheetRow,
  parsePatientSlot,
  pushSheetRow,
} from "@/lib/manage-sheets";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const toMin = (hhmm: string) =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

const SLOT_MESSAGES: Record<string, string> = {
  descanso: "Esa hora cae en el tiempo de descanso (13:00–14:00).",
  ultima_cita:
    "Esa hora ya no alcanza: la última cita empieza a las 12:00 en la mañana y a las 17:00 en la tarde.",
  ocupado: "Ese horario ya está ocupado.",
};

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
  const startISO = String(body.startISO ?? "");
  if (!id || !UUID_RE.test(id) || !token) {
    return Response.json({ ok: false, message: "Link no válido." }, { status: 401 });
  }
  const datePart = startISO.slice(0, 10);
  const timePart = startISO.slice(11, 16);
  if (
    !DATE_RE.test(datePart) ||
    !TIME_RE.test(timePart) ||
    startISO.length !== 19 ||
    startISO[10] !== "T"
  ) {
    return Response.json(
      { ok: false, message: "Fecha y hora inválidas (YYYY-MM-DDTHH:MM:00)." },
      { status: 400 }
    );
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
  const org = await loadOrg(supabase, organizationId);
  if (!org) {
    return Response.json({ ok: false, message: "Organización no encontrada." }, { status: 404 });
  }
  const appt = await loadAppointmentFull(supabase, organizationId, id);
  if (!appt) {
    return Response.json({ ok: false, message: "Esa cita no existe." }, { status: 404 });
  }
  if (appt.status === "cancelled") {
    return Response.json(
      { ok: false, message: "Esta cita ya está cancelada, no se puede reagendar." },
      { status: 409 }
    );
  }
  if (appt.status === "completed") {
    return Response.json(
      { ok: false, message: "Esta cita ya se atendió, no se puede reagendar." },
      { status: 409 }
    );
  }
  if (appt.status === "conflict") {
    return Response.json(
      { ok: false, message: "Esta cita está en conflicto: reagéndala desde el panel." },
      { status: 409 }
    );
  }

  // Fecha: no pasada, no domingo, no hora pasada hoy (30 min margen).
  const today = clinicWallISO(new Date().toISOString()).slice(0, 10);
  if (datePart < today) {
    return Response.json({ ok: false, message: "Esa fecha ya pasó." }, { status: 409 });
  }
  if (new Date(`${datePart}T12:00:00`).getDay() === 0) {
    return Response.json(
      { ok: false, message: "El domingo la clínica está cerrada." },
      { status: 409 }
    );
  }
  if (datePart === today) {
    const nowMin = toMin(clinicWallISO(new Date().toISOString()).slice(11, 16)) + 30;
    if (toMin(timePart) <= nowMin) {
      return Response.json({ ok: false, message: "Esa hora ya pasó." }, { status: 409 });
    }
  }

  // Disponibilidad con la misma regla del link y la voz (Paciente 1
  // y 2), sin contar la propia cita que se mueve.
  const existing = (await listBlockingForDay(supabase, org, datePart)).filter(
    (a) => a.id !== id
  );
  const slot = checkVoiceSlot(existing, org, startISO, appt.duration_minutes);
  if (!slot.ok) {
    return Response.json(
      { ok: false, message: SLOT_MESSAGES[slot.motivo] ?? "Ese horario no está libre." },
      { status: 409 }
    );
  }

  // Datos viejos (para mover la fila de la hoja después).
  const oldStart = appt.start_time;
  const patientSlot = parsePatientSlot(appt.notes);

  // Nuevo fin, misma duración del servicio.
  const startDate = new Date(startISO);
  const endDate = new Date(startDate.getTime() + appt.duration_minutes * 60_000);
  const p = (n: number) => String(n).padStart(2, "0");
  const endISO = `${datePart}T${p(endDate.getHours())}:${p(endDate.getMinutes())}:00`;

  // Lugar nuevo en las notas (solo si ya llevaba el marcador).
  let notes = appt.notes;
  if (notes && /\[patient_slot:\d\]/.test(notes)) {
    notes = notes.replace(/\[patient_slot:\d\]/, `[patient_slot:${slot.lugar}]`);
  }

  // 1. Actualizar la nube.
  const { error: updateError } = await supabase
    .from("appointments")
    .update({
      start_time: attachClinicOffset(startISO),
      end_time: attachClinicOffset(endISO),
      notes,
    })
    .eq("id", id)
    .eq("organization_id", organizationId);
  if (updateError) {
    return Response.json({ ok: false, message: updateError.message }, { status: 500 });
  }
  const moved = await loadAppointmentFull(supabase, organizationId, id);

  // 2. Mover el evento de Google (mismo event id, nueva hora).
  let google: { done: boolean; action?: string; reason?: string } = {
    done: false,
    reason: "Sin evento de Google.",
  };
  if (moved) {
    const r = await pushAppointmentToGoogle(supabase, org, moved);
    google = r.done
      ? { done: true, action: r.action }
      : { done: false, reason: r.reason };
  }

  // 3. Mover la fila de la hoja: borrar la vieja y escribir la nueva
  //    (best-effort; si falla, la cita igual quedó movida en Vincimia
  //    y en Google).
  const sheetDelete = await deleteSheetRow(organizationId, secret, {
    patient_name: appt.contactName,
    start_date: clinicDateOf(oldStart),
    start_time: clinicTimeOf(oldStart),
    patient_slot: patientSlot,
  });
  const sheetPush = await pushSheetRow(organizationId, secret, id);

  return Response.json({
    ok: true,
    message: "Cita reagendada.",
    start_time: moved?.start_time ?? attachClinicOffset(startISO),
    end_time: moved?.end_time ?? attachClinicOffset(endISO),
    lugar: slot.lugar,
    google,
    sheet: {
      delete: sheetDelete.ok
        ? { ok: true }
        : { ok: false, message: sheetDelete.message },
      push: sheetPush.ok
        ? { ok: true }
        : { ok: false, message: sheetPush.message },
    },
  });
}
