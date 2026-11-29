// Motor de voz para Vapi — Vincimia Agenda.
// Lo usa POST /api/voice/vapi (webhook único de Vapi). Reutiliza el
// motor de citas de server-booking.ts (resolveOrgBySlug, resolveService,
// findOrCreateContact, insertCloudAppointment) y las reglas de
// anti-overlap.ts (última cita 12:00/17:00, descanso, buffer). No
// duplica lógica de negocio: solo agrega la regla de 2 pacientes por
// horario (Paciente 1 y Paciente 2) y la idempotencia por llamada.
// Solo vive en rutas /api/* (service_role). Nada de esto se importa
// en el navegador.
//
// Las citas nacen PENDIENTES con source=vapi_voice. El webhook NUNCA
// manda WhatsApp ni promete confirmación por WhatsApp (decisión de
// Salvador 2026-11-28: Vincimia no manda mensajes a clientes reales
// por ahora; Confirmafy es el único que confirma).

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_POLICY,
  DEFAULT_PROMOTION,
  findOrCreateContact,
  insertCloudAppointment,
  resolveOrgBySlug,
  resolveService,
  type CloudOrg,
} from "./server-booking";
import { overlapsBreak, startAfterLastAllowed } from "./anti-overlap";
import { clinicDayRange, clinicWallISO } from "./clinic-time";
import { detectPhoneCountry } from "./phone";

export const VOICE_ORG_SLUG = "clinica-dentiplus";
export const VOICE_SOURCE = "vapi_voice";

/** Servicios de primera vez y cortos: los únicos que pueden ir como
 *  Paciente 2 a una hora que ya tiene 1 paciente (misma regla que la
 *  hoja de promotores: prospectos de primera vez, tratamientos de
 *  15 a 30 min). Se decide por duración, no por nombre. */
const MAX_SHORT_DURATION_MIN = 30;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const BLOCKING_STATUSES = ["pending", "confirmed", "completed"];

/** Fecha "YYYY-MM-DD" de hoy en hora de pared de Mexicali (no la del
 *  servidor, que corre en UTC). */
function todayClinic(): string {
  return clinicWallISO(new Date().toISOString()).slice(0, 10);
}

/** Hora "HH:MM" de ahora en hora de pared de Mexicali. */
function nowClinicHHMM(): string {
  return clinicWallISO(new Date().toISOString()).slice(11, 16);
}

/** 0 = domingo, …, 6 = sábado (igual que freeSlots en anti-overlap). */
function weekdayOf(fecha: string): number {
  return new Date(`${fecha}T12:00:00`).getDay();
}

function overlaps(
  aStart: Date,
  aEnd: Date,
  bStart: Date,
  bEnd: Date,
  buffer: number
): boolean {
  const aEndBuf = new Date(aEnd.getTime() + buffer * 60_000);
  const bEndBuf = new Date(bEnd.getTime() + buffer * 60_000);
  return aStart < bEndBuf && bStart < aEndBuf;
}

interface WallAppt {
  id: string;
  start: Date;
  end: Date;
}

/** Citas que bloquean un día, en hora de pared (las de Supabase
 *  vienen en UTC y la nueva se lee tal cual: misma conversión que
 *  checkCloudOverlap en server-booking.ts). */
export async function listBlockingForDay(
  supabase: SupabaseClient,
  org: CloudOrg,
  fecha: string
): Promise<WallAppt[]> {
  const range = clinicDayRange(fecha);
  const { data } = await supabase
    .from("appointments")
    .select("id, start_time, end_time")
    .eq("organization_id", org.id)
    .in("status", BLOCKING_STATUSES)
    .gte("start_time", range.start)
    .lte("start_time", range.end);
  return (data ?? []).map((a) => ({
    id: (a as { id: string }).id,
    start: new Date(
      clinicWallISO((a as { start_time: string }).start_time)
    ),
    end: new Date(clinicWallISO((a as { end_time: string }).end_time)),
  }));
}

/** ¿Cuántas citas que bloquean se traslapan con [inicio, inicio +
 *  duración) usando el buffer de la org? */
function countOverlapping(
  existing: WallAppt[],
  startISO: string,
  durationMinutes: number,
  buffer: number
): number {
  const start = new Date(startISO);
  const end = new Date(start.getTime() + durationMinutes * 60_000);
  return existing.filter((a) => overlaps(start, end, a.start, a.end, buffer))
    .length;
}

export type SlotCheck =
  | { ok: true; lugar: 1 | 2 }
  | { ok: false; motivo: "ocupado" | "descanso" | "ultima_cita" };

/** ¿Ese inicio tiene lugar? Misma regla en la consulta y en la
 *  reserva: 0 citas que se traslapan → Paciente 1; 1 cita y servicio
 *  corto (≤ 30 min) → Paciente 2; 2 o más, o 1 con servicio largo →
 *  ocupado. El descanso y la última cita (12:00 / 17:00) bloquean
 *  antes que el conteo. */
export function checkVoiceSlot(
  existing: WallAppt[],
  org: CloudOrg,
  startISO: string,
  durationMinutes: number
): SlotCheck {
  if (overlapsBreak(startISO, durationMinutes, org.break_start, org.break_end)) {
    return { ok: false, motivo: "descanso" };
  }
  if (
    startAfterLastAllowed(
      startISO.slice(11, 16),
      org.break_start,
      org.break_end
    )
  ) {
    return { ok: false, motivo: "ultima_cita" };
  }
  const count = countOverlapping(
    existing,
    startISO,
    durationMinutes,
    org.buffer_minutes ?? 15
  );
  if (count === 0) return { ok: true, lugar: 1 };
  if (count === 1 && durationMinutes <= MAX_SHORT_DURATION_MIN) {
    return { ok: true, lugar: 2 };
  }
  return { ok: false, motivo: "ocupado" };
}

export interface Hueco {
  hora_inicio: string;
  hora_fin: string;
  lugar: 1 | 2;
}

export type ConsultarResult =
  | {
      ok: true;
      fecha: string;
      servicio: string;
      huecos: Hueco[];
    }
  | {
      ok: false;
      motivo: "fecha_pasada" | "cerrado" | "sin_huecos" | "sin_servicio";
      mensaje: string;
    };

const toMin = (hhmm: string) =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

function endHHMM(horaInicio: string, durationMinutes: number): string {
  const total = toMin(horaInicio) + durationMinutes;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(total / 60))}:${p(total % 60)}`;
}

/** Horarios libres para un día y un servicio. Candidatos cada 30 min
 *  de 9:00 a 12:00 y de 14:00 a 17:00; la comida y la última cita se
 *  leen de la org (hoy 13:00–14:00, verificado en vivo). Devuelve
 *  máximo 5 huecos, ordenados por hora. Si el día es hoy, no ofrece
 *  inicios que ya pasaron (con 30 min de margen: el paciente debe
 *  alcanzar a llegar 15 min antes). */
export async function consultarHuecos(
  supabase: SupabaseClient,
  fecha: string,
  servicio: string,
  preferencia: "manana" | "tarde" | "cualquiera"
): Promise<ConsultarResult> {
  if (!DATE_RE.test(fecha)) {
    return {
      ok: false,
      motivo: "fecha_pasada",
      mensaje: "No entendí la fecha. ¿Me la repite?",
    };
  }
  if (fecha < todayClinic()) {
    return {
      ok: false,
      motivo: "fecha_pasada",
      mensaje: "Esa fecha ya pasó. ¿Le busco otro día?",
    };
  }
  if (weekdayOf(fecha) === 0) {
    return {
      ok: false,
      motivo: "cerrado",
      mensaje:
        "El domingo la clínica está cerrada. ¿Le busco otro día entre lunes y sábado?",
    };
  }
  const org = await resolveOrgBySlug(supabase, VOICE_ORG_SLUG);
  if (!org) {
    return {
      ok: false,
      motivo: "sin_servicio",
      mensaje: "No pude revisar los horarios ahorita. ¿Me permite intentarlo de nuevo?",
    };
  }
  // Si el servicio no existe en la nube: duración 45 min y precio 0,
  // mismo fallback que el link público (el asistente lo trata como
  // valoración). Las duraciones y precios reales llegan cuando la
  // clínica registre los servicios en el panel.
  const service = await resolveService(supabase, org.id, servicio);
  const existing = await listBlockingForDay(supabase, org, fecha);
  const breakStartMin = org.break_start ? toMin(org.break_start) : 13 * 60;
  const breakEndMin = org.break_end ? toMin(org.break_end) : 14 * 60;
  const isToday = fecha === todayClinic();
  const nowMin = toMin(nowClinicHHMM()) + 30; // margen para llegar
  const candidatos: string[] = [];
  for (let h = 9; h <= 12; h++) {
    for (const m of [0, 30]) candidatos.push(`${String(h).padStart(2, "0")}:${m === 0 ? "00" : "30"}`);
  }
  for (let h = 14; h <= 17; h++) {
    for (const m of [0, 30]) candidatos.push(`${String(h).padStart(2, "0")}:${m === 0 ? "00" : "30"}`);
  }
  const huecos: Hueco[] = [];
  for (const hhmm of candidatos) {
    const startMin = toMin(hhmm);
    if (preferencia === "manana" && startMin >= breakStartMin) continue;
    if (preferencia === "tarde" && startMin < breakEndMin) continue;
    if (isToday && startMin <= nowMin) continue;
    const slot = checkVoiceSlot(
      existing,
      org,
      `${fecha}T${hhmm}:00`,
      service.duration_minutes
    );
    if (!slot.ok) continue;
    huecos.push({
      hora_inicio: hhmm,
      hora_fin: endHHMM(hhmm, service.duration_minutes),
      lugar: slot.lugar,
    });
    if (huecos.length >= 5) break;
  }
  if (huecos.length === 0) {
    return {
      ok: false,
      motivo: "sin_huecos",
      mensaje: "Ese día ya no hay horarios libres. ¿Le busco otro día?",
    };
  }
  return { ok: true, fecha, servicio, huecos };
}

/** Horarios libres para REAGENDAR una cita (link de gestión).
 *  Misma regla que consultarHuecos (Paciente 1 y 2, descanso,
 *  última cita 12:00/17:00, solo horas futuras hoy), pero para una
 *  organización cualquiera y SIN contar la propia cita que se mueve
 *  (si no, su propio horario saldría ocupado). Devuelve TODOS los
 *  huecos libres del día, ordenados por hora. */
export async function huecosParaReagendar(
  supabase: SupabaseClient,
  org: CloudOrg,
  fecha: string,
  durationMinutes: number,
  excludeAppointmentId?: string | null
): Promise<Hueco[]> {
  const existing = (await listBlockingForDay(supabase, org, fecha)).filter(
    (a) => !excludeAppointmentId || a.id !== excludeAppointmentId
  );
  const isToday = fecha === todayClinic();
  const nowMin = toMin(nowClinicHHMM()) + 30; // margen para llegar
  const candidatos: string[] = [];
  for (let h = 9; h <= 12; h++) {
    for (const m of [0, 30])
      candidatos.push(`${String(h).padStart(2, "0")}:${m === 0 ? "00" : "30"}`);
  }
  for (let h = 14; h <= 17; h++) {
    for (const m of [0, 30])
      candidatos.push(`${String(h).padStart(2, "0")}:${m === 0 ? "00" : "30"}`);
  }
  const huecos: Hueco[] = [];
  for (const hhmm of candidatos) {
    const startMin = toMin(hhmm);
    if (isToday && startMin <= nowMin) continue;
    const slot = checkVoiceSlot(
      existing,
      org,
      `${fecha}T${hhmm}:00`,
      durationMinutes
    );
    if (!slot.ok) continue;
    huecos.push({
      hora_inicio: hhmm,
      hora_fin: endHHMM(hhmm, durationMinutes),
      lugar: slot.lugar,
    });
  }
  return huecos;
}

// --- Resumen en voz alta (español, para que el agente lo lea tal cual) ---

const DIAS = [
  "domingo",
  "lunes",
  "martes",
  "miércoles",
  "jueves",
  "viernes",
  "sábado",
];
const MESES = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];
const UNIDADES = [
  "cero",
  "uno",
  "dos",
  "tres",
  "cuatro",
  "cinco",
  "seis",
  "siete",
  "ocho",
  "nueve",
  "diez",
  "once",
  "doce",
  "trece",
  "catorce",
  "quince",
  "dieciséis",
  "diecisiete",
  "dieciocho",
  "diecinueve",
  "veinte",
  "veintiuno",
  "veintidós",
  "veintitrés",
  "veinticuatro",
  "veinticinco",
  "veintiséis",
  "veintisiete",
  "veintiocho",
  "veintinueve",
  "treinta",
  "treinta y uno",
];

/** Número en palabras, de 0 a 999 (precios de bienvenida y días). */
export function numeroEnPalabras(n: number): string {
  if (n < 0 || !Number.isInteger(n)) return String(n);
  if (n <= 31) return UNIDADES[n];
  if (n < 100) {
    const d = Math.floor(n / 10);
    const r = n % 10;
    const decenas = [
      "",
      "",
      "veinte",
      "treinta",
      "cuarenta",
      "cincuenta",
      "sesenta",
      "setenta",
      "ochenta",
      "noventa",
    ];
    return r === 0 ? decenas[d] : `${decenas[d]} y ${UNIDADES[r]}`;
  }
  if (n < 1000) {
    if (n === 100) return "cien";
    const c = Math.floor(n / 100);
    const r = n % 100;
    const centenas = [
      "",
      "ciento",
      "doscientos",
      "trescientos",
      "cuatrocientos",
      "quinientos",
      "seiscientos",
      "setecientos",
      "ochocientos",
      "novecientos",
    ];
    return r === 0 ? centenas[c] : `${centenas[c]} ${numeroEnPalabras(r)}`;
  }
  return String(n);
}

/** "10:00" → "las diez de la mañana"; "14:30" → "las dos y media
 *  de la tarde"; "12:00" → "las doce del mediodía". */
export function horaEnPalabras(hhmm: string): string {
  const h = Number(hhmm.slice(0, 2));
  const m = Number(hhmm.slice(3, 5));
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const articulo = h12 === 1 ? "la" : "las";
  const horaPalabra = h12 === 1 ? "una" : numeroEnPalabras(h12);
  const minutos =
    m === 0
      ? ""
      : m === 30
        ? " y media"
        : m === 15
          ? " y cuarto"
          : ` y ${numeroEnPalabras(m)}`;
  const momento =
    h === 12 ? "del mediodía" : h < 12 ? "de la mañana" : "de la tarde";
  return `${articulo} ${horaPalabra}${minutos} ${momento}`;
}

/** "2026-12-01" + "10:00" + "Valoración" + 0 →
 *  "Su cita quedó para el martes primero de diciembre a las diez de
 *  la mañana, valoración, sin costo." */
export function buildResumen(
  fecha: string,
  horaInicio: string,
  servicio: string,
  precio: number
): string {
  const dia = Number(fecha.slice(8, 10));
  const mes = MESES[Number(fecha.slice(5, 7)) - 1];
  const diaPalabra = dia === 1 ? "primero" : numeroEnPalabras(dia);
  const precioTexto =
    precio > 0 ? `${numeroEnPalabras(precio)} pesos` : "sin costo";
  return (
    `Su cita quedó para el ${DIAS[weekdayOf(fecha)]} ${diaPalabra} de ${mes} ` +
    `a ${horaEnPalabras(horaInicio)}, ${servicio.toLowerCase()}, ${precioTexto}.`
  );
}

export interface AgendarInput {
  nombre: string;
  telefono: string;
  fecha: string;
  hora_inicio: string;
  servicio: string;
  tiene_whatsapp: boolean;
  /** message.call.id de Vapi (único por llamada): clave de
   *  idempotencia. Sin él no se puede deduplicar un reintento. */
  vapiCallId?: string | null;
  /** message.call.customer.number (E.164): si la herramienta no trae
   *  teléfono, se usa el número desde el que llama. */
  callerPhone?: string | null;
}

export type AgendarResult =
  | {
      ok: true;
      cita_id: string;
      fecha: string;
      hora_inicio: string;
      servicio: string;
      precio: number;
      lugar: 1 | 2;
      estado: "pendiente";
      resumen: string;
    }
  | { ok: false; conflicto?: boolean; mensaje: string };

/** Cita ya creada por esta misma llamada de Vapi (reintento de red):
 *  se busca por [vapi_call:<id>] en las notas, dentro del día de la
 *  cita. Sin esto, un reintento crea dos citas. */
async function findAppointmentByVapiCall(
  supabase: SupabaseClient,
  orgId: string,
  fecha: string,
  vapiCallId: string
): Promise<{
  id: string;
  start_time: string;
  price: number;
  status: string;
  notes: string | null;
  service_id: string | null;
} | null> {
  const range = clinicDayRange(fecha);
  const { data } = await supabase
    .from("appointments")
    .select("id, start_time, price, status, notes, service_id")
    .eq("organization_id", orgId)
    .gte("start_time", range.start)
    .lte("start_time", range.end);
  const hit = (data ?? []).find((a) =>
    ((a as { notes?: string | null }).notes ?? "").includes(
      `[vapi_call:${vapiCallId}]`
    )
  );
  return (hit as {
    id: string;
    start_time: string;
    price: number;
    status: string;
    notes: string | null;
    service_id: string | null;
  } | null) ?? null;
}

function lugarFromNotes(notes: string | null): 1 | 2 {
  const m = /\[patient_slot:([12])\]/.exec(notes ?? "");
  return m && m[1] === "2" ? 2 : 1;
}

/** Crea la cita pendiente (source=vapi_voice). Re-verifica el hueco
 *  en el momento de crear: alguien pudo ocupar el lugar entre la
 *  consulta y la reserva. Si ya no hay lugar → conflicto (el
 *  asistente vuelve a llamar a consultar_huecos, no inventa hora). */
export async function agendarCita(
  supabase: SupabaseClient,
  input: AgendarInput
): Promise<AgendarResult> {
  const nombre = input.nombre.trim();
  const telefono = (input.telefono || input.callerPhone || "").trim();
  const fecha = input.fecha.trim();
  const horaInicio = input.hora_inicio.trim();
  const servicio = input.servicio.trim();
  if (
    !nombre ||
    !telefono ||
    !servicio ||
    !DATE_RE.test(fecha) ||
    !TIME_RE.test(horaInicio)
  ) {
    return {
      ok: false,
      mensaje:
        "Me falta el nombre, el teléfono, la fecha o la hora para registrarla.",
    };
  }
  if (fecha < todayClinic()) {
    return { ok: false, mensaje: "Esa fecha ya pasó. ¿Le busco otro día?" };
  }
  if (weekdayOf(fecha) === 0) {
    return {
      ok: false,
      mensaje:
        "El domingo la clínica está cerrada. ¿Le busco otro día entre lunes y sábado?",
    };
  }
  const org = await resolveOrgBySlug(supabase, VOICE_ORG_SLUG);
  if (!org) {
    return {
      ok: false,
      mensaje: "No pude registrarla ahorita. ¿Me permite intentarlo de nuevo?",
    };
  }
  const service = await resolveService(supabase, org.id, servicio);
  const vapiCallId = (input.vapiCallId ?? "").trim() || null;

  // 1) Idempotencia: si esta misma llamada ya creó la cita, se
  // devuelve la existente en vez de duplicarla.
  if (vapiCallId) {
    const existing = await findAppointmentByVapiCall(
      supabase,
      org.id,
      fecha,
      vapiCallId
    );
    if (existing) {
      const horaGuardada = clinicWallISO(existing.start_time).slice(11, 16);
      return {
        ok: true,
        cita_id: existing.id,
        fecha,
        hora_inicio: horaGuardada,
        servicio,
        precio: Number(existing.price ?? 0),
        lugar: lugarFromNotes(existing.notes),
        estado: "pendiente",
        resumen: buildResumen(
          fecha,
          horaGuardada,
          servicio,
          Number(existing.price ?? 0)
        ),
      };
    }
  }

  // 2) Re-verificar el hueco en el momento de crear.
  const startISO = `${fecha}T${horaInicio}:00`;
  const existing = await listBlockingForDay(supabase, org, fecha);
  const slot = checkVoiceSlot(existing, org, startISO, service.duration_minutes);
  if (!slot.ok) {
    return {
      ok: false,
      conflicto: true,
      mensaje:
        slot.motivo === "descanso"
          ? "Ese horario cae en la hora de comida de la clínica, de 1 a 2 de la tarde."
          : slot.motivo === "ultima_cita"
            ? "La última cita de la mañana empieza a las 12:00 y la de la tarde a las 17:00."
            : "Ese horario se acaba de ocupar.",
    };
  }

  // 3) Contacto (actualiza el nombre si el teléfono ya existía,
  // igual que el link público) y cita pendiente.
  const contactId = await findOrCreateContact(
    supabase,
    org.id,
    nombre,
    telefono,
    detectPhoneCountry(telefono)
  );
  const lugar = slot.lugar;
  // La nota lleva póliza y promoción (las lee la hoja de promotores
  // y Google), el lugar ([patient_slot:N]), la llamada de Vapi y el
  // origen por voz. Si no tiene WhatsApp: "Confirmar por llamada".
  // No se usa defaultBookingNotes() tal cual: su texto dice
  // "Reservó desde el link público", que aquí no es cierto.
  const notes =
    `Póliza: ${DEFAULT_POLICY} · Promoción: ${DEFAULT_PROMOTION} · ` +
    `Reservó por llamada (agente de voz Vapi). [patient_slot:${lugar}]` +
    (vapiCallId ? ` [vapi_call:${vapiCallId}]` : "") +
    (input.tiene_whatsapp ? "" : " Confirmar por llamada.");
  const saved = await insertCloudAppointment(supabase, {
    organizationId: org.id,
    contactId,
    serviceId: service.id,
    doctorId: null,
    startISO,
    durationMinutes: service.duration_minutes,
    price: service.price,
    status: "pending",
    source: VOICE_SOURCE,
    notes,
  });
  if ("error" in saved) {
    return {
      ok: false,
      mensaje: "No pude registrarla ahorita. ¿Me permite intentarlo de nuevo?",
    };
  }
  return {
    ok: true,
    cita_id: saved.id,
    fecha,
    hora_inicio: horaInicio,
    servicio,
    precio: service.price,
    lugar,
    estado: "pendiente",
    resumen: buildResumen(fecha, horaInicio, servicio, service.price),
  };
}
