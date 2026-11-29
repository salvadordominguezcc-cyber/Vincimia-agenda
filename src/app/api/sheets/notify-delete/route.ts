// Aviso de borrado hoja → Vincimia: cuando se limpia la fila de un
// paciente en la hoja de promotores, la cita NO se borra: solo queda
// marcada para revisar. La promotora pudo borrar la celda por accidente.
// POST /api/sheets/notify-delete
//   { organization_id, patient_name?, start_date, start_time, patient_slot? }
// Authorization: Bearer <excel_webhook_secret de la organización>
// - Busca la cita (pending/confirmed, no cancelada) de ese día y hora.
//   Con nombre, el nombre debe coincidir; sin nombre, usa el lugar
//   (patient_slot) y, con una sola cita a esa hora, esa.
// - Le agrega "[Revisar: borrado en la hoja]" a las notas (sin columna
//   nueva en Supabase). Si ya la trae, no se duplica.
// - NUNCA cambia el estado, NUNCA toca Google Calendar ni WhatsApp y
//   NUNCA borra la cita: el borrado real se decide a mano en el panel.
// - Si no hay cita que coincida, responde ok con marked:0.
// - action:"clear" + appointment_id: quita la marca de las notas (lo
//   usa el panel cuando Salvador ya revisó la cita).
// La llama el disparador instalable onEdit del receptor de la hoja
// (scripts/apps-script-agenda-a-sheets.gs). Un onEdit simple no puede
// llamar a webhooks externos; el instalable sí.

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import { clinicDayRange, clinicTimeOf } from "@/lib/clinic-time";

/** La marca que se agrega a las notas. El panel tiene su propia copia
 *  en src/lib/store.ts para mostrar la insignia "Revisar" (no se
 *  importa desde aquí: un route no puede exportar constantes). */
const REVIEW_MARK = "[Revisar: borrado en la hoja]";

function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTime(time: string): string | null {
  const m = String(time ?? "").trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

function slotOf(notes: string | null): number | null {
  const m = /\[patient_slot:([12])\]/.exec(notes ?? "");
  return m ? Number(m[1]) : null;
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
  const secret = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!organizationId || !secret) {
    return Response.json(
      { ok: false, message: "Faltan organization_id o el secreto Bearer." },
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

  // Quitar la marca (el panel, cuando Salvador ya revisó la cita).
  if (String(body.action ?? "") === "clear") {
    const appointmentId = String(body.appointment_id ?? "");
    if (!appointmentId) {
      return Response.json(
        { ok: false, message: "Falta appointment_id para quitar la marca." },
        { status: 400 }
      );
    }
    const { data: appt } = await supabase
      .from("appointments")
      .select("id, notes")
      .eq("id", appointmentId)
      .eq("organization_id", organizationId)
      .single();
    if (!appt) {
      return Response.json({ ok: false, message: "Cita no encontrada en la nube." }, { status: 404 });
    }
    const notes = String((appt as { notes?: string | null }).notes ?? "")
      .replace(REVIEW_MARK, "")
      .replace(/\s{2,}/g, " ")
      .trim();
    const { error } = await supabase
      .from("appointments")
      .update({ notes: notes || null })
      .eq("id", appointmentId)
      .eq("organization_id", organizationId);
    if (error) {
      return Response.json({ ok: false, message: error.message }, { status: 500 });
    }
    return Response.json({ ok: true, cleared: true, appointment_id: appointmentId });
  }

  // Marcar para revisar (el disparador de la hoja).
  const patientName = String(body.patient_name ?? "").trim();
  const startDate = String(body.start_date ?? "").trim();
  const startTime = normalizeTime(String(body.start_time ?? ""));
  const slotRaw = body.patient_slot;
  const patientSlot =
    slotRaw === 2 || slotRaw === "2" ? 2 : slotRaw === 1 || slotRaw === "1" ? 1 : null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !startTime) {
    return Response.json(
      { ok: false, message: "Faltan start_date (AAAA-MM-DD) o start_time (HH:MM)." },
      { status: 400 }
    );
  }
  const range = clinicDayRange(startDate);
  const { data: dayAppts, error: dayError } = await supabase
    .from("appointments")
    .select("id, start_time, status, notes, created_at, contact_id")
    .eq("organization_id", organizationId)
    .in("status", ["pending", "confirmed"])
    .gte("start_time", range.start)
    .lte("start_time", range.end);
  if (dayError) {
    return Response.json({ ok: false, message: dayError.message }, { status: 500 });
  }
  const atTime = (dayAppts ?? []).filter(
    (a) => clinicTimeOf(String((a as { start_time: string }).start_time)) === startTime
  );
  if (atTime.length === 0) {
    return Response.json({
      ok: true,
      marked: 0,
      message: "No hay cita pendiente ni confirmada ese día a esa hora: no se marcó nada.",
    });
  }

  // Nombres de los contactos de esas citas (para comparar con el de la hoja).
  const contactIds = [...new Set(atTime.map((a) => (a as { contact_id: string | null }).contact_id).filter(Boolean))] as string[];
  const namesById: Record<string, string> = {};
  if (contactIds.length > 0) {
    const { data: contacts } = await supabase
      .from("contacts")
      .select("id, full_name")
      .in("id", contactIds);
    for (const c of contacts ?? []) {
      namesById[(c as { id: string }).id] = String((c as { full_name?: string | null }).full_name ?? "");
    }
  }
  const withName = atTime.map((a) => ({
    ...(a as { id: string; start_time: string; status: string; notes: string | null; created_at: string }),
    contactName: namesById[(a as { contact_id: string | null }).contact_id ?? ""] ?? "",
  }));

  let target: (typeof withName)[number] | null = null;
  const wantName = normalizeName(patientName);
  if (wantName) {
    const byName = withName.filter((a) => normalizeName(a.contactName) === wantName);
    if (byName.length === 1) {
      target = byName[0];
    } else if (byName.length > 1 && patientSlot !== null) {
      target = byName.find((a) => slotOf(a.notes) === patientSlot) ?? null;
    }
    // Con nombre y sin coincidencia: no se marca nada (el nombre de
    // la hoja no es el de la cita; marcar otra sería un error).
    if (!target) {
      return Response.json({
        ok: true,
        marked: 0,
        message: `No hay cita de "${patientName}" ese día a esa hora: no se marcó nada.`,
      });
    }
  } else if (withName.length === 1) {
    target = withName[0];
  } else if (patientSlot !== null) {
    target =
      withName.find((a) => slotOf(a.notes) === patientSlot) ??
      [...withName].sort((x, y) => x.created_at.localeCompare(y.created_at))[patientSlot - 1] ??
      null;
    // Sin nombre y con 2 citas sin lugar registrado: el más antiguo
    // es el Paciente 1 (el primer lugar que se ocupó). Si el lugar
    // pedido no existe, no se marca nada.
    if (!target) {
      return Response.json({
        ok: true,
        marked: 0,
        message: "Hay 2 citas a esa hora y no se pudo determinar el lugar: no se marcó nada.",
      });
    }
  } else {
    return Response.json({
      ok: true,
      marked: 0,
      message: "Hay 2 citas a esa hora y no vino nombre ni lugar: no se marcó nada.",
    });
  }

  const currentNotes = String(target.notes ?? "");
  if (currentNotes.includes(REVIEW_MARK)) {
    return Response.json({
      ok: true,
      marked: 1,
      already: true,
      appointment_id: target.id,
      patient: target.contactName,
      message: "La cita ya estaba marcada para revisar.",
    });
  }
  const newNotes = currentNotes ? `${currentNotes} ${REVIEW_MARK}` : REVIEW_MARK;
  const { error: updateError } = await supabase
    .from("appointments")
    .update({ notes: newNotes })
    .eq("id", target.id)
    .eq("organization_id", organizationId);
  if (updateError) {
    return Response.json({ ok: false, message: updateError.message }, { status: 500 });
  }
  return Response.json({
    ok: true,
    marked: 1,
    appointment_id: target.id,
    patient: target.contactName,
    start_time: startTime,
    message: "Cita marcada para revisar (no se borró ni se tocó su evento de Google).",
  });
}
