// Reagendar una cita desde la Bandeja (solo equipo).
// POST /api/inbox/reschedule  { organization_id, appointment_id, startISO }
// Authorization: Bearer <excel_webhook_secret de la organización>
// startISO = "YYYY-MM-DDTHH:MM:00" en hora de la clínica.
// Misma validación que el link público de gestión (Paciente 1 y 2,
// descanso 13:00–14:00, última cita 12:00/17:00, solo horas futuras):
// actualiza la nube, mueve el evento de Google (mismo event id) y
// mueve la fila de la hoja (best-effort). No toca el interruptor de
// confirmaciones: con confirmaciones apagadas, Google rechaza el
// movimiento y la cita se mueve solo en Vincimia (igual que en el
// link público).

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
  const organizationId = String(body.organization_id ?? "");
  const id = String(body.appointment_id ?? "");
  const startISO = String(body.startISO ?? "");
  const secret = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!organizationId || !id || !UUID_RE.test(id) || !startISO || !secret) {
    return Response.json(
      { ok: false, message: "Faltan organization_id, appointment_id, startISO o el secreto Bearer." },
      { status: 400 }
    );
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
      { ok: false, message: "Esta cita está en conflicto: revísala en la Agenda." },
      { status: 409 }
    );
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
  const oldStart = appt.start_time;
  const patientSlot = parsePatientSlot(appt.notes);
  const startDate = new Date(startISO);
  const endDate = new Date(startDate.getTime() + appt.duration_minutes * 60_000);
  const p = (n: number) => String(n).padStart(2, "0");
  const endISO = `${datePart}T${p(endDate.getHours())}:${p(endDate.getMinutes())}:00`;
  let notes = appt.notes;
  if (notes && /\[patient_slot:\d\]/.test(notes)) {
    notes = notes.replace(/\[patient_slot:\d\]/, `[patient_slot:${slot.lugar}]`);
  }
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
      delete: sheetDelete.ok ? { ok: true } : { ok: false, message: sheetDelete.message },
      push: sheetPush.ok ? { ok: true } : { ok: false, message: sheetPush.message },
    },
  });
}
