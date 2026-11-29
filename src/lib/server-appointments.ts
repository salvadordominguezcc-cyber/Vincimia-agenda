// Ayudas de servidor para Fase 2: cargar una cita con sus datos desde
// Supabase, armar el texto de confirmación y empujarla a Google Calendar.
// Solo se usa en rutas /api/* (service_role). La app del panel sigue
// leyendo sus datos del aparato; estas rutas trabajan sobre la nube, así
// que solo actúan cuando la cita existe en Supabase (semilla, Sheets o
// citas creadas por el servidor). Si la cita solo existe en el aparato,
// devuelven "not_in_cloud" y el panel sigue mostrando el texto para
// copiar a mano, como antes.

import type { SupabaseClient } from "@supabase/supabase-js";
import { formatClinicDate, formatClinicTime } from "./clinic-time";
import {
  createGoogleEvent,
  deleteGoogleEvent,
  googleEventBody,
  refreshGoogleAccessToken,
  updateGoogleEvent,
  siteUrl,
  type AppointmentForGoogle,
} from "./google";
import {
  normalizeStoredPhone,
  sendWhatsAppReview,
  whatsappConfigured,
} from "./whatsapp";
import { reviewRequestText, reviewUrlFor } from "./reviews";
import { loadOrgSecret, manageToken, manageUrl } from "./manage-token";

export interface OrgRow {
  id: string;
  name: string;
  slug: string;
  buffer_minutes: number;
  break_start: string | null;
  break_end: string | null;
  google_calendar_sync: boolean;
  connected_google_email: string | null;
  google_calendar_id: string;
  google_refresh_token: string | null;
  whatsapp_bot_enabled: boolean;
  /** Interruptor de confirmaciones de Vincimia (migración 010).
   *  undefined = columna aún no aplicada en Supabase → se trata
   *  como TRUE (comportamiento actual, sin cambios). */
  vincimia_confirmations_enabled?: boolean | null;
  /** Link de Google para reseñas (migración 007).
   *  undefined = columna aún no aplicada en Supabase. */
  google_review_url?: string | null;
}

export interface ApptFull {
  id: string;
  organization_id: string;
  contact_id: string | null;
  service_id: string | null;
  promoter_id: string | null;
  doctor_id: string | null;
  start_time: string;
  end_time: string;
  duration_minutes: number;
  price: number;
  status: string;
  source: string;
  notes: string | null;
  proposed_times: string | null;
  whatsapp_confirmed: boolean;
  google_event_id: string | null;
  contactName: string;
  contactPhone: string | null;
  serviceName: string;
  doctorName: string | null;
  /** Especialidad del doctor: decide el color del evento en Google. */
  doctorSpecialty: string | null;
  /** Póliza de la cita (se guarda en las notas como
   *  "Póliza: NO POLIZA /SALVADOR"). */
  policy: string | null;
  /** Nombre del promotor que trajo la cita, si lo tiene. */
  promoterName: string | null;
}

/** Columnas que existen en el esquema base de organizations.
 *  Las opcionales (migración 007 google_review_url, migración 010
 *  vincimia_confirmations_enabled) se piden aparte: si alguna aún no
 *  existe en Supabase, el select fallaría y la organización parecería
 *  no existir — eso fue lo que rompió Confirmar en vivo el 2026-11-26
 *  (404 "Organización no encontrada", sin Google ni WhatsApp). */
const ORG_BASE_COLUMNS =
  "id, name, slug, buffer_minutes, break_start, break_end, google_calendar_sync, connected_google_email, google_calendar_id, google_refresh_token, whatsapp_bot_enabled";
const ORG_FULL_COLUMNS = `${ORG_BASE_COLUMNS}, vincimia_confirmations_enabled, google_review_url`;

export async function loadOrg(
  supabase: SupabaseClient,
  organizationId: string
): Promise<OrgRow | null> {
  const first = await supabase
    .from("organizations")
    .select(ORG_FULL_COLUMNS)
    .eq("id", organizationId)
    .single();
  if (!first.error) return (first.data as OrgRow | null) ?? null;
  // Una columna opcional aún no existe (migración 007 o 010 sin
  // aplicar): reintentar solo con las columnas base. Las opcionales
  // quedan undefined y sus llamadas las tratan con sus valores por
  // defecto (confirmaciones prendidas; sin link de reseñas). Sin
  // este reintento, el select fallaría y la organización parecería
  // no existir, aunque la cita sí esté en la nube.
  const fallback = await supabase
    .from("organizations")
    .select(ORG_BASE_COLUMNS)
    .eq("id", organizationId)
    .single();
  if (fallback.error) return null;
  return (fallback.data as OrgRow | null) ?? null;
}

export async function loadAppointmentFull(
  supabase: SupabaseClient,
  organizationId: string,
  appointmentId: string
): Promise<ApptFull | null> {
  const { data: appt } = await supabase
    .from("appointments")
    .select("*")
    .eq("id", appointmentId)
    .eq("organization_id", organizationId)
    .single();
  if (!appt) return null;
  const [contact, service, doctor, promoter] = await Promise.all([
    appt.contact_id
      ? supabase.from("contacts").select("full_name, phone").eq("id", appt.contact_id).single()
      : Promise.resolve({ data: null }),
    appt.service_id
      ? supabase.from("services").select("name").eq("id", appt.service_id).single()
      : Promise.resolve({ data: null }),
    appt.doctor_id
      ? supabase.from("doctors").select("name, specialty").eq("id", appt.doctor_id).single()
      : Promise.resolve({ data: null }),
    appt.promoter_id
      ? supabase.from("promoters").select("name").eq("id", appt.promoter_id).single()
      : Promise.resolve({ data: null }),
  ]);
  // La póliza viaja en las notas ("Póliza: NO POLIZA /SALVADOR · ...").
  const policyMatch = typeof appt.notes === "string"
    ? appt.notes.match(/Póliza:\s*([^·\n]+)/i)
    : null;
  return {
    ...(appt as ApptFull),
    contactName: (contact.data as { full_name?: string } | null)?.full_name ?? "Sin contacto",
    contactPhone: (contact.data as { phone?: string | null } | null)?.phone ?? null,
    serviceName: (service.data as { name?: string } | null)?.name ?? "Servicio",
    doctorName: (doctor.data as { name?: string } | null)?.name ?? null,
    doctorSpecialty: (doctor.data as { specialty?: string | null } | null)?.specialty ?? null,
    policy: policyMatch ? policyMatch[1].trim() : null,
    promoterName: (promoter.data as { name?: string } | null)?.name ?? null,
  };
}

/** ¿Es la primera vez que viene este paciente? Igual que en el panel:
 *  primera vez si no tiene ninguna cita anterior (no cancelada, no en
 *  conflicto, no en pausa). */
export async function isFirstVisitCloud(
  supabase: SupabaseClient,
  appt: ApptFull
): Promise<boolean> {
  if (!appt.contact_id) return true;
  const { data } = await supabase
    .from("appointments")
    .select("id, start_time, status")
    .eq("organization_id", appt.organization_id)
    .eq("contact_id", appt.contact_id)
    .lt("start_time", appt.start_time)
    .not("status", "in", '("cancelled","conflict","on_hold")');
  return !data || data.length === 0;
}

/** Texto de confirmación de una cita en la nube. Fecha y hora en
 *  hora de la clínica (Mexicali). */
export function confirmationTextCloud(
  orgName: string,
  appt: ApptFull,
  firstVisit: boolean
): string {
  const date = formatClinicDate(appt.start_time);
  const time = formatClinicTime(appt.start_time);
  let text =
    `Hola ${appt.contactName}, tu cita en ${orgName} está confirmada: ` +
    `${appt.serviceName}${appt.doctorName ? ` con ${appt.doctorName}` : ""} el ${date} a las ${time}.`;
  if (firstVisit) {
    text +=
      " Te recomendamos llegar 15 minutos antes para llenar tu historial clínico.";
  } else {
    text += " Te esperamos.";
  }
  return text;
}

/** Texto de solicitud de reseña al completar la cita (nube).
 *  Mismo texto que en el modo demo (src/lib/messages.ts). */
export function reviewRequestTextCloud(
  orgName: string,
  appt: ApptFull,
  reviewUrl: string
): string {
  return reviewRequestText(orgName, appt.contactName, reviewUrl);
}

export interface ReviewRequestResult {
  status: "queued" | "sent" | "failed" | "no_phone";
  reason?: string;
  messageId?: string;
}

/** Disparo de reseñas: al marcar una cita como completada, guarda la
 *  solicitud en review_requests y, si WhatsApp está conectado y el bot
 *  activado, manda el link de calificación al paciente.
 *  Si WhatsApp NO está conectado, la solicitud queda en cola (status
 *  "queued") con el motivo: nada se simula como enviado. Si la cita ya
 *  tenía una solicitud enviada o en cola, no se vuelve a mandar.
 *  Si la migración 007 aún no está aplicada, la inserción falla y se
 *  devuelve el motivo sin romper el check-in. */
export async function queueReviewRequest(
  supabase: SupabaseClient,
  org: OrgRow,
  appt: ApptFull
): Promise<ReviewRequestResult> {
  const reviewUrl = reviewUrlFor(siteUrl(), org.slug, appt.id);
  const { data: existing } = await supabase
    .from("review_requests")
    .select("id, status")
    .eq("organization_id", org.id)
    .eq("appointment_id", appt.id)
    .in("status", ["queued", "sent"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing) {
    return {
      status: existing.status as "queued" | "sent",
      reason: "Ya había una solicitud para esta cita.",
    };
  }

  const phone = normalizeStoredPhone(appt.contactPhone);
  let result: ReviewRequestResult;
  if (!org.whatsapp_bot_enabled) {
    result = { status: "queued", reason: "El bot está apagado para este negocio." };
  } else if (!whatsappConfigured()) {
    result = { status: "queued", reason: "WhatsApp no configurado en el servidor." };
  } else if (!phone) {
    result = { status: "no_phone", reason: "El paciente no tiene teléfono guardado." };
  } else {
    try {
      const text = reviewRequestTextCloud(org.name, appt, reviewUrl);
      const sent = await sendWhatsAppReview(phone, text, [
        appt.contactName,
        org.name,
        reviewUrl,
      ]);
      result = { status: "sent", messageId: sent.messageId };
    } catch (e) {
      result = { status: "failed", reason: `WhatsApp: ${String(e)}` };
    }
  }

  const { error: insertError } = await supabase.from("review_requests").insert({
    organization_id: org.id,
    appointment_id: appt.id,
    contact_id: appt.contact_id,
    phone,
    review_url: reviewUrl,
    status: result.status,
    whatsapp_message_id:
      result.status === "sent" ? result.messageId : null,
    error: result.status === "sent" ? null : result.reason,
    sent_at: result.status === "sent" ? new Date().toISOString() : null,
  });
  if (insertError) {
    // La cola no se pudo guardar (probable: falta aplicar la migración
    // 007). El check-in ya se hizo; se avisa el motivo sin romper nada.
    return {
      status: result.status,
      reason: `${result.status === "sent" ? "Enviada pero " : ""}No se pudo guardar en la cola de reseñas: ${insertError.message}`,
    };
  }
  return result;
}

function toGoogleAppt(
  org: OrgRow,
  appt: ApptFull,
  manageLink?: string | null
): AppointmentForGoogle {
  return {
    id: appt.id,
    start_time: appt.start_time,
    end_time: appt.end_time,
    status: appt.status,
    notes: appt.notes,
    contactName: appt.contactName,
    contactPhone: appt.contactPhone,
    serviceName: appt.serviceName,
    doctorName: appt.doctorName,
    doctorSpecialty: appt.doctorSpecialty,
    policy: appt.policy,
    promoterName: appt.promoterName,
    source: appt.source,
    manageLink: manageLink ?? null,
    orgName: org.name,
    siteUrl: siteUrl(),
  };
}

export type GooglePushResult =
  | { done: false; reason: string }
  | { done: true; action: "created" | "updated" | "deleted" | "skipped"; eventId: string | null };

/** ¿Están prendidas las confirmaciones de Vincimia para este negocio?
 *  Solo un FALSE explícito las apaga. undefined/null (columna aún no
 *  aplicada, migración 010 pendiente) se trata como TRUE para no
 *  cambiar el comportamiento en vivo sin que el dueño lo pida. */
export function vincimiaConfirmationsEnabled(org: OrgRow): boolean {
  return org.vincimia_confirmations_enabled !== false;
}

/** Empuja una cita a Google Calendar (o la borra si se canceló).
 *  No hace nada si Google no está conectado. Si las confirmaciones de
 *  Vincimia están apagadas (migración 010, Confirmafy sigue activo),
 *  NO crea ni actualiza el evento con el formato Confirmafy: solo una
 *  cancelación sigue borrando el evento que ya existía, para no dejar
 *  citas canceladas en Google. Devuelve el motivo cuando no se pudo,
 *  para que el panel lo muestre en palabras normales. */
export async function pushAppointmentToGoogle(
  supabase: SupabaseClient,
  org: OrgRow,
  appt: ApptFull
): Promise<GooglePushResult> {
  if (!org.google_calendar_sync || !org.google_refresh_token) {
    return { done: false, reason: "Google Calendar no conectado." };
  }
  if (!vincimiaConfirmationsEnabled(org) && appt.status !== "cancelled") {
    return {
      done: false,
      reason: "Confirmaciones de Vincimia apagadas (Confirmafy confirma).",
    };
  }
  let accessToken: string;
  try {
    accessToken = await refreshGoogleAccessToken(org.google_refresh_token);
  } catch (e) {
    return { done: false, reason: `No se pudo renovar la sesión de Google: ${String(e)}` };
  }
  const calendarId = org.google_calendar_id || "primary";
  // Link de gestión en la descripción del evento (solo al crear o
  // actualizar; al cancelar el evento se borra y no hace falta).
  // Si no hay secreto, el evento se crea igual, sin el link.
  let manageLink: string | null = null;
  if (appt.status !== "cancelled") {
    const secret = await loadOrgSecret(supabase, org.id);
    if (secret) {
      manageLink = manageUrl(siteUrl(), appt.id, await manageToken(appt.id, secret));
    }
  }
  const gAppt = toGoogleAppt(org, appt, manageLink);
  try {
    if (appt.status === "cancelled") {
      if (!appt.google_event_id) return { done: true, action: "skipped", eventId: null };
      await deleteGoogleEvent(accessToken, calendarId, appt.google_event_id);
      await supabase
        .from("appointments")
        .update({ google_event_id: null })
        .eq("id", appt.id);
      return { done: true, action: "deleted", eventId: null };
    }
    if (appt.status === "conflict" || appt.status === "on_hold") {
      // En pausa o en conflicto no se publica en Google: no bloquea.
      return { done: true, action: "skipped", eventId: appt.google_event_id };
    }
    if (appt.google_event_id) {
      const ev = await updateGoogleEvent(accessToken, calendarId, appt.google_event_id, gAppt);
      return { done: true, action: "updated", eventId: ev.id };
    }
    const ev = await createGoogleEvent(accessToken, calendarId, gAppt);
    await supabase
      .from("appointments")
      .update({ google_event_id: ev.id })
      .eq("id", appt.id);
    return { done: true, action: "created", eventId: ev.id };
  } catch (e) {
    return { done: false, reason: `Google Calendar: ${String(e)}` };
  }
}

export { googleEventBody };
