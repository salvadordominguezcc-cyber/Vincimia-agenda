// Resumen público de una cita para el link de gestión (cancelar /
// reagendar), huecos libres para reagendar, y acuñar el link desde
// el panel. GET /api/appointments/manage
//   ?id=<uuid>&t=<token>                          → resumen de la cita
//   ?id=<uuid>&t=<token>&slots=1&date=YYYY-MM-DD  → huecos libres
//   ?mint=1&organization_id=<uuid>&appointment_id=<uuid>
//       + Authorization: Bearer <secreto>        → URL de gestión
// El token es HMAC del id con el secreto de la org (ver
// src/lib/manage-token.ts). Token incorrecto → 401 y no se devuelve
// nada de la cita. La página pública /gestionar/[id] usa esta ruta.

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import { formatClinicDate, formatClinicTime } from "@/lib/clinic-time";
import { loadAppointmentFull, loadOrg } from "@/lib/server-appointments";
import { huecosParaReagendar } from "@/lib/server-voice";
import {
  loadOrgSecret,
  manageToken,
  manageUrl,
  verifyManageToken,
} from "@/lib/manage-token";
import { siteUrl } from "@/lib/google";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Nombre + dirección + horario de la org para el encabezado de la
 *  página. address/hours_text son migración 011: si aún no existen,
 *  se devuelve solo el nombre. */
async function loadOrgPublic(
  supabase: NonNullable<ReturnType<typeof supabaseServer>>,
  organizationId: string
): Promise<{ name: string; address: string | null; hours_text: string | null }> {
  const { data, error } = await supabase
    .from("organizations")
    .select("name, address, hours_text")
    .eq("id", organizationId)
    .single();
  if (!error && data) {
    return {
      name: (data as { name: string }).name,
      address: (data as { address?: string | null }).address ?? null,
      hours_text: (data as { hours_text?: string | null }).hours_text ?? null,
    };
  }
  const fallback = await supabase
    .from("organizations")
    .select("name")
    .eq("id", organizationId)
    .single();
  return {
    name: ((fallback.data as { name?: string } | null)?.name ?? "Dentiplus Mexicali"),
    address: null,
    hours_text: null,
  };
}

export async function GET(req: Request) {
  const supabase = supabaseServer();
  if (!supabase) {
    return Response.json({ ok: false, message: "Supabase no configurado." }, { status: 503 });
  }
  const q = new URL(req.url).searchParams;

  // --- Acuñar el link desde el panel (con el secreto de la org) ---
  if (q.get("mint") === "1") {
    const organizationId = q.get("organization_id") ?? "";
    const appointmentId = q.get("appointment_id") ?? "";
    const secret = (req.headers.get("authorization") ?? "")
      .replace(/^Bearer\s+/i, "")
      .trim();
    if (!organizationId || !appointmentId || !secret) {
      return Response.json(
        { ok: false, message: "Faltan datos para generar el link." },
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
    const { data: appt } = await supabase
      .from("appointments")
      .select("id")
      .eq("id", appointmentId)
      .eq("organization_id", organizationId)
      .single();
    if (!appt) {
      return Response.json(
        { ok: false, message: "Esa cita no está en la nube (solo existe en el aparato)." },
        { status: 404 }
      );
    }
    const token = await manageToken(appointmentId, secret);
    return Response.json({
      ok: true,
      url: manageUrl(siteUrl(), appointmentId, token),
    });
  }

  // --- Resumen o huecos: id + token del link ---
  const id = q.get("id") ?? "";
  const token = q.get("t") ?? "";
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
  const org = await loadOrg(supabase, organizationId);
  if (!org) {
    return Response.json({ ok: false, message: "Organización no encontrada." }, { status: 404 });
  }
  const appt = await loadAppointmentFull(supabase, organizationId, id);
  if (!appt) {
    return Response.json({ ok: false, message: "Esa cita no existe." }, { status: 404 });
  }

  // --- Huecos libres para reagendar (sin contar la propia cita) ---
  if (q.get("slots") === "1") {
    const date = q.get("date") ?? "";
    if (!DATE_RE.test(date)) {
      return Response.json(
        { ok: false, message: "Fecha inválida (YYYY-MM-DD)." },
        { status: 400 }
      );
    }
    const slots = await huecosParaReagendar(
      supabase,
      org,
      date,
      appt.duration_minutes,
      id
    );
    return Response.json({ ok: true, date, slots });
  }

  // --- Resumen de la cita ---
  const orgPublic = await loadOrgPublic(supabase, organizationId);
  return Response.json({
    ok: true,
    appointment: {
      id: appt.id,
      patient: appt.contactName,
      date: formatClinicDate(appt.start_time),
      time: formatClinicTime(appt.start_time),
      start_time: appt.start_time,
      end_time: appt.end_time,
      service: appt.serviceName,
      doctor: appt.doctorName,
      status: appt.status,
      duration_minutes: appt.duration_minutes,
      price: appt.price,
    },
    org: {
      name: org.name,
      address: orgPublic.address,
      hours_text: orgPublic.hours_text,
    },
  });
}
