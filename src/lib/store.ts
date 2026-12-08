// Almacén del MVP en modo demo: todo vive en localStorage del navegador.
// Cuando Supabase esté configurado, los datos reales viven en la nube
// (ver supabase/schema.sql y las rutas /api/*); este almacén sirve para
// probar el anti-empalme sin cuentas ni llaves. Nada se simula como nube:
// la etiqueta "Modo demo" está visible en todo el panel.
"use client";

import { findConflict, overlapsBreak, startAfterLastAllowed } from "./anti-overlap";
import {
  DEMO_APPOINTMENTS,
  DEMO_CONTACTS,
  DEMO_DOCTORS,
  DEMO_ORG,
  DEMO_PROMOTERS,
  DEMO_SEED_APPOINTMENT_IDS,
  DEMO_SEED_CONTACT_IDS,
  DEMO_SEED_DOCTOR_IDS,
  DEMO_SEED_PROMOTER_IDS,
  DEMO_SEED_SERVICE_IDS,
  DEMO_SERVICES,
  todayISO,
} from "./demo-data";
import type {
  Appointment,
  Contact,
  Doctor,
  LinkPromoter,
  Organization,
  Promoter,
  PromoterConversation,
  Service,
  SourceType,
  StatusType,
} from "./types";
import { SPECIALTY_LABEL, STATUS_LABEL } from "./types";
import type { FeedbackItem, ReviewRequest } from "./reviews";

const KEY = "vincimia-agenda-demo-v1";

export interface StoreData {
  org: Organization;
  services: Service[];
  promoters: Promoter[];
  /** Links personalizados de reserva por promotora (pestaña
   *  Promotores): solo nombre + slug, sin comisiones. Vive solo
   *  en el aparato; no se sincroniza con la nube. */
  linkPromoters: LinkPromoter[];
  contacts: Contact[];
  appointments: Appointment[];
  doctors: Doctor[];
  /** Reseñas del módulo de Reseñas (migración 007). Vacío al inicio:
   *  no hay calificaciones de ejemplo. */
  feedback: FeedbackItem[];
  /** Solicitudes de reseña encoladas/enviadas al completar citas. */
  reviewRequests: ReviewRequest[];
  /** Conversaciones viejas con el bot (antes embudo de promotores
   *  virtuales, eliminado 2026-11-26). Se conserva el campo para no
   *  romper almacenes viejos; ya no se crean filas nuevas. */
  conversations: PromoterConversation[];
  seededFor: string;
  /**
   * true cuando el usuario borró los datos de ejemplo en Ajustes.
   * Evita que loadStore() vuelva a sembrar las citas de ejemplo al
   * cambiar el día: sin este flag, borrar la agenda solo duraba un día.
   */
  demoCleared?: boolean;
}

/** Id único para citas y contactos nuevos (Date.now() solo puede
 *  repetirse si se crean dos en el mismo milisegundo). */
function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Links personalizados que ya se compartieron (no cambiar los
 *  slugs: Dra. Liz → liz, Yessenia → yessenia). Aparecen al abrir
 *  la pestaña Promotores por primera vez. */
export const DEFAULT_LINK_PROMOTERS: LinkPromoter[] = [
  { id: "lp-liz", name: "Dra. Liz", slug: "liz", created_at: "2026-11-28T00:00:00.000Z" },
  { id: "lp-yessenia", name: "Yessenia", slug: "yessenia", created_at: "2026-11-28T00:00:00.000Z" },
];

/** Misma validación que la página de reserva (?promotora=):
 *  solo letras (con acentos), espacios y guiones, máx. 40. */
export const PROMOTER_SLUG_RE =
  /^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ][A-Za-zÁÉÍÓÚÜÑáéíóúüñ \-']{0,39}$/;

/** Deriva el slug del nombre: minúsculas, sin acentos, solo lo
 *  que acepta la reserva. "Dra. Liz" → "dra liz". El usuario
 *  puede acortarlo a mano (ej. "liz"). */
export function slugifyPromoterName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 \-']/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

/** URL completa del link personalizado de una promotora. */
export function promoterLinkUrl(slug: string, orgSlug: string, origin: string): string {
  return `${origin}/reserva/${orgSlug}?promotora=${encodeURIComponent(slug)}`;
}

function seed(): StoreData {
  return {
    org: DEMO_ORG,
    services: DEMO_SERVICES,
    promoters: DEMO_PROMOTERS,
    linkPromoters: DEFAULT_LINK_PROMOTERS,
    contacts: DEMO_CONTACTS,
    appointments: DEMO_APPOINTMENTS,
    doctors: DEMO_DOCTORS,
    feedback: [],
    reviewRequests: [],
    conversations: [],
    seededFor: todayISO(),
    demoCleared: false,
  };
}

/**
 * Limpieza de los datos de ejemplo sembrados (por id, no por
 * nombre): quita del almacén los doctores, servicios, citas,
 * clientes y promotores de ejemplo, SOLO si no tienen citas reales
 * asociadas. Una cita real es la que no es de ejemplo (su id no
 * está en la lista) y no apunta a un cliente de ejemplo; las que
 * ya viven en la nube (id UUID) siempre son reales. Lo demás no
 * se toca: ni "Dr. denti", ni los servicios reales (Valoracion y
 * las promos), ni las citas reales. Si un dato de ejemplo sí tiene
 * una cita real asociada, se conserva para no dejar esa cita sin
 * doctor, servicio o cliente. Aprobado por Salvador 2026-11-28.
 * Devuelve el mismo almacén si no hay nada que quitar.
 */
export function cleanDemoSeedData(data: StoreData): StoreData {
  const appointments = data.appointments ?? [];
  const isDemoAppt = (a: Appointment) => DEMO_SEED_APPOINTMENT_IDS.includes(a.id);
  const isDemoContact = (id: string | null) =>
    !!id && DEMO_SEED_CONTACT_IDS.includes(id);
  // Una cita local real también empieza con "apt-": lo que la
  // distingue de una de ejemplo es su id exacto y su cliente.
  const isRealAppt = (a: Appointment) =>
    !isDemoAppt(a) && (!a.id.startsWith("apt-") || !isDemoContact(a.contact_id));
  const realAppts = appointments.filter(isRealAppt);
  const realDoctorIds = new Set(
    realAppts.map((a) => a.doctor_id).filter((x): x is string => !!x)
  );
  const realServiceIds = new Set(
    realAppts.map((a) => a.service_id).filter((x): x is string => !!x)
  );
  const realContactIds = new Set(
    realAppts.map((a) => a.contact_id).filter((x): x is string => !!x)
  );
  const realPromoterIds = new Set(
    realAppts.map((a) => a.promoter_id).filter((x): x is string => !!x)
  );
  const doctors = (data.doctors ?? []).filter(
    (d) => !DEMO_SEED_DOCTOR_IDS.includes(d.id) || realDoctorIds.has(d.id)
  );
  const services = (data.services ?? []).filter(
    (s) => !DEMO_SEED_SERVICE_IDS.includes(s.id) || realServiceIds.has(s.id)
  );
  const contacts = (data.contacts ?? []).filter(
    (c) => !DEMO_SEED_CONTACT_IDS.includes(c.id) || realContactIds.has(c.id)
  );
  const promoters = (data.promoters ?? []).filter(
    (p) => !DEMO_SEED_PROMOTER_IDS.includes(p.id) || realPromoterIds.has(p.id)
  );
  const keptAppts = appointments.filter((a) => !isDemoAppt(a));
  if (
    doctors.length === (data.doctors ?? []).length &&
    services.length === (data.services ?? []).length &&
    contacts.length === (data.contacts ?? []).length &&
    promoters.length === (data.promoters ?? []).length &&
    keptAppts.length === appointments.length
  ) {
    return data;
  }
  return {
    ...data,
    doctors,
    services,
    appointments: keptAppts,
    contacts,
    promoters,
  };
}

export function loadStore(): StoreData {
  if (typeof window === "undefined") return seed();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) {
      const s = seed();
      localStorage.setItem(KEY, JSON.stringify(s));
      return s;
    }
    const parsed = JSON.parse(raw) as StoreData;
    // Migración suave: los almacenes viejos no tenían doctores ni
    // tiempo de descanso. Sin descanso guardado, no hay descanso.
    if (!parsed.doctors) parsed.doctors = DEMO_DOCTORS;
    if (parsed.org && parsed.org.break_start === undefined) {
      parsed.org.break_start = null;
      parsed.org.break_end = null;
    }
    if (parsed.org && parsed.org.google_review_url === undefined) {
      parsed.org.google_review_url = null;
    }
    if (!parsed.appointments) parsed.appointments = [];
    // Migración suave del módulo de Reseñas: los almacenes viejos no
    // tenían feedback ni solicitudes; arrancan vacíos, sin inventar nada.
    if (!parsed.feedback) parsed.feedback = [];
    if (!parsed.reviewRequests) parsed.reviewRequests = [];
    // Los almacenes viejos no tenían conversaciones; arrancan vacías.
    if (!parsed.conversations) parsed.conversations = [];
    // Migración suave de la pestaña Promotores: los almacenes
    // viejos no tenían links; arrancan con Dra. Liz y Yessenia.
    if (!parsed.linkPromoters) parsed.linkPromoters = DEFAULT_LINK_PROMOTERS;
    // Cada día se regeneran las citas de ejemplo para que la Agenda
    // de hoy siempre tenga datos con los que probar el anti-empalme.
    // Salvo que el usuario ya haya borrado los datos de ejemplo en
    // Ajustes: en ese caso no se vuelve a sembrar nada.
    if (parsed.seededFor !== todayISO()) {
      if (parsed.demoCleared) {
        const kept: StoreData = { ...parsed, seededFor: todayISO() };
        const cleaned = cleanDemoSeedData(kept);
        localStorage.setItem(KEY, JSON.stringify(cleaned));
        return cleaned;
      }
      const s = seed();
      s.services = parsed.services;
      s.promoters = parsed.promoters;
      s.linkPromoters = parsed.linkPromoters ?? DEFAULT_LINK_PROMOTERS;
      s.contacts = parsed.contacts;
      s.doctors = parsed.doctors;
      s.org = parsed.org;
      const cleaned = cleanDemoSeedData(s);
      localStorage.setItem(KEY, JSON.stringify(cleaned));
      return cleaned;
    }
    const cleaned = cleanDemoSeedData(parsed);
    if (cleaned !== parsed) localStorage.setItem(KEY, JSON.stringify(cleaned));
    return cleaned;
  } catch {
    return seed();
  }
}

export function saveStore(data: StoreData) {
  if (typeof window === "undefined") return;
  localStorage.setItem(KEY, JSON.stringify(data));
}

export function resetDemo() {
  if (typeof window === "undefined") return;
  localStorage.removeItem(KEY);
  window.location.reload();
}

/**
 * Borra los datos de ejemplo (citas, clientes, servicios y promotores)
 * y marca el almacén para que no se vuelvan a sembrar al cambiar el día.
 * La organización NO se toca: queda con los datos que el usuario haya
 * puesto en Ajustes, lista para cargar los datos reales.
 */
export function clearDemoData(data: StoreData): StoreData {
  const next: StoreData = {
    ...data,
    services: [],
    promoters: [],
    // Los links de promotoras NO se borran: son configuración real
    // (Dra. Liz, Yessenia), no datos de ejemplo.
    linkPromoters: data.linkPromoters ?? DEFAULT_LINK_PROMOTERS,
    contacts: [],
    appointments: [],
    doctors: [],
    feedback: [],
    reviewRequests: [],
    conversations: [],
    demoCleared: true,
  };
  saveStore(next);
  return next;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** ¿Este id ya vive en la nube? (id UUID, no "apt-..." ni "svc-...").
 *  Las tablas de la nube usan UUID, así que un id de ejemplo con
 *  texto nunca puede estar ahí; solo los doctores de ejemplo
 *  (a111...-a555...) tienen id UUID y sí pueden estar en la nube. */
export function isUuidId(id: string): boolean {
  return UUID_RE.test(id);
}

/** Renglón borrable del selector "Borrar datos de prueba" en
 *  Ajustes: solo datos de ejemplo (id de seed) y citas locales de
 *  prueba. Los datos reales nunca aparecen aquí. */
export type TestItemKind =
  | "appointments"
  | "contacts"
  | "services"
  | "doctors"
  | "promoters";

export interface TestItem {
  kind: TestItemKind;
  id: string;
  label: string;
  detail: string;
  badge: "Ejemplo" | "Prueba";
}

/** Lista lo borrable del selector, agrupado por tipo en la página.
 *  Citas: las de ejemplo (id de seed) y las locales de prueba (id
 *  no UUID, solo viven en este aparato). Clientes, servicios,
 *  doctores y promotores: solo filas con id de ejemplo. Una fila de
 *  ejemplo no se ofrece si una cita que queda (no de ejemplo)
 *  todavía la usa, para no dejarla sin doctor, servicio o cliente.
 *  Las citas de la nube (id UUID) nunca salen: esas se borran en
 *  Agenda. */
export function listTestItems(data: StoreData): TestItem[] {
  const items: TestItem[] = [];
  const appointments = data.appointments ?? [];
  const isDemoAppt = (a: Appointment) =>
    DEMO_SEED_APPOINTMENT_IDS.includes(a.id);
  // La cita de ejemplo apunta a un cliente de ejemplo: eso no
  // protege la fila; solo protege una cita que queda y no es de
  // ejemplo (una cita real o de prueba que usa ese doctor, servicio
  // o cliente).
  const usedByKeptAppt = (id: string) =>
    appointments.some(
      (a) =>
        !isDemoAppt(a) &&
        (a.doctor_id === id ||
          a.service_id === id ||
          a.contact_id === id ||
          a.promoter_id === id)
    );
  for (const a of appointments) {
    const detail =
      `${serviceName(data, a.service_id)} · ${fmtDate(a.start_time)} ` +
      `${fmtTime(a.start_time)} · ${doctorName(data, a.doctor_id)} · ` +
      `${STATUS_LABEL[a.status] ?? a.status}`;
    if (isDemoAppt(a)) {
      items.push({
        kind: "appointments",
        id: a.id,
        label: contactName(data, a.contact_id),
        detail,
        badge: "Ejemplo",
      });
    } else if (!isUuidId(a.id)) {
      items.push({
        kind: "appointments",
        id: a.id,
        label: contactName(data, a.contact_id),
        detail,
        badge: "Prueba",
      });
    }
  }
  for (const c of data.contacts ?? []) {
    if (DEMO_SEED_CONTACT_IDS.includes(c.id) && !usedByKeptAppt(c.id)) {
      items.push({
        kind: "contacts",
        id: c.id,
        label: c.full_name,
        detail: c.phone ?? "Sin teléfono",
        badge: "Ejemplo",
      });
    }
  }
  for (const s of data.services ?? []) {
    if (DEMO_SEED_SERVICE_IDS.includes(s.id) && !usedByKeptAppt(s.id)) {
      items.push({
        kind: "services",
        id: s.id,
        label: s.name,
        detail: `$${s.price} · ${s.duration_minutes} min`,
        badge: "Ejemplo",
      });
    }
  }
  for (const d of data.doctors ?? []) {
    if (DEMO_SEED_DOCTOR_IDS.includes(d.id) && !usedByKeptAppt(d.id)) {
      items.push({
        kind: "doctors",
        id: d.id,
        label: d.name,
        detail: SPECIALTY_LABEL[d.specialty] ?? d.specialty,
        badge: "Ejemplo",
      });
    }
  }
  for (const p of data.promoters ?? []) {
    if (DEMO_SEED_PROMOTER_IDS.includes(p.id) && !usedByKeptAppt(p.id)) {
      items.push({
        kind: "promoters",
        id: p.id,
        label: p.name,
        detail: p.code ? `Código ${p.code}` : "Sin código",
        badge: "Ejemplo",
      });
    }
  }
  return items;
}

function isDemoSeedId(kind: TestItemKind, id: string): boolean {
  switch (kind) {
    case "appointments":
      return DEMO_SEED_APPOINTMENT_IDS.includes(id);
    case "contacts":
      return DEMO_SEED_CONTACT_IDS.includes(id);
    case "services":
      return DEMO_SEED_SERVICE_IDS.includes(id);
    case "doctors":
      return DEMO_SEED_DOCTOR_IDS.includes(id);
    case "promoters":
      return DEMO_SEED_PROMOTER_IDS.includes(id);
  }
}

/** Borra del almacén solo los renglones de prueba elegidos en el
 *  selector. Una fila de ejemplo que todavía usa una cita que queda
 *  y no es de ejemplo no se borra, para no dejarla sin doctor,
 *  servicio o cliente. Si se borró algo de ejemplo, marca
 *  demoCleared para que no se vuelva a sembrar. Los datos reales
 *  nunca se tocan aquí: ni siquiera aparecen en el selector. */
export function deleteTestItems(
  data: StoreData,
  selected: { kind: TestItemKind; id: string }[]
): StoreData {
  const idsByKind = new Map<TestItemKind, Set<string>>();
  for (const s of selected) {
    if (!idsByKind.has(s.kind)) idsByKind.set(s.kind, new Set());
    idsByKind.get(s.kind)!.add(s.id);
  }
  const apptIds = idsByKind.get("appointments") ?? new Set<string>();
  const appointments = (data.appointments ?? []).filter(
    (a) => !apptIds.has(a.id)
  );
  const isDemoAppt = (a: Appointment) =>
    DEMO_SEED_APPOINTMENT_IDS.includes(a.id);
  const usedByKeptAppt = (id: string) =>
    appointments.some(
      (a) =>
        !isDemoAppt(a) &&
        (a.doctor_id === id ||
          a.service_id === id ||
          a.contact_id === id ||
          a.promoter_id === id)
    );
  const drop = <T extends { id: string }>(kind: TestItemKind, rows: T[]): T[] => {
    const ids = idsByKind.get(kind);
    if (!ids || ids.size === 0) return rows;
    return rows.filter((r) => !ids.has(r.id) || usedByKeptAppt(r.id));
  };
  const deletedDemo = selected.some((s) => isDemoSeedId(s.kind, s.id));
  const next: StoreData = {
    ...data,
    appointments,
    contacts: drop("contacts", data.contacts ?? []),
    services: drop("services", data.services ?? []),
    doctors: drop("doctors", data.doctors ?? []),
    promoters: drop("promoters", data.promoters ?? []),
    demoCleared: Boolean(data.demoCleared || deletedDemo),
  };
  saveStore(next);
  return next;
}

export function doctorName(data: StoreData, id: string | null): string {
  if (!id) return "Sin asignar";
  return data.doctors.find((d) => d.id === id)?.name ?? "Sin asignar";
}

export function doctorById(data: StoreData, id: string | null): Doctor | null {
  if (!id) return null;
  return data.doctors.find((d) => d.id === id) ?? null;
}

/** ¿El doctor atiende ese día a esa hora (la cita completa, no solo el inicio)? */
export function doctorWorksAt(
  doctor: Doctor,
  dateISO: string,
  time: string,
  durationMinutes: number
): { ok: boolean; reason?: string } {
  const weekday = new Date(`${dateISO}T12:00:00`).getDay();
  const day = (doctor.schedule ?? []).find((d) => d.weekday === weekday);
  if (!day || !day.active) {
    return { ok: false, reason: "ese día no atiende" };
  }
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const start = toMin(time);
  const end = start + durationMinutes;
  if (start < toMin(day.start) || end > toMin(day.end)) {
    return {
      ok: false,
      reason: `ese día atiende de ${day.start} a ${day.end}`,
    };
  }
  return { ok: true };
}

export function contactName(data: StoreData, id: string | null): string {
  return data.contacts.find((c) => c.id === id)?.full_name ?? "Sin contacto";
}

export function contactPhone(data: StoreData, id: string | null): string {
  return data.contacts.find((c) => c.id === id)?.phone ?? "";
}

export function serviceName(data: StoreData, id: string | null): string {
  return data.services.find((s) => s.id === id)?.name ?? "Servicio";
}

export function promoterName(data: StoreData, id: string | null): string {
  return data.promoters.find((p) => p.id === id)?.name ?? "—";
}

export function fmtTime(iso: string): string {
  return iso.slice(11, 16);
}

export function fmtDate(iso: string): string {
  return iso.slice(0, 10);
}

export interface NewAppointmentInput {
  clientName: string;
  clientPhone: string;
  serviceId: string;
  date: string;
  time: string;
  promoterId: string | null;
  source: SourceType;
  doctorId?: string | null;
  notes?: string;
}

export interface CreateResult {
  ok: boolean;
  appointment?: Appointment;
  conflictWith?: Appointment;
  error?: string;
}

/** Crea una cita aplicando el motor anti-empalmes. Si choca, no se guarda
 *  como cita normal: el llamador decide si la registra como "conflict". */
export function createAppointment(
  data: StoreData,
  input: NewAppointmentInput
): CreateResult {
  const service = data.services.find((s) => s.id === input.serviceId);
  if (!service) return { ok: false, error: "Servicio no encontrado." };
  if (!input.clientName.trim())
    return { ok: false, error: "Falta el nombre del cliente." };
  // Si hay doctor elegido, la cita debe caer dentro de su horario.
  const doctor = input.doctorId ? doctorById(data, input.doctorId) : null;
  if (input.doctorId && !doctor) {
    return { ok: false, error: "Ese doctor no existe." };
  }
  if (doctor && doctor.active) {
    const works = doctorWorksAt(doctor, input.date, input.time, service.duration_minutes);
    if (!works.ok) {
      return {
        ok: false,
        error: `${doctor.name} no atiende ${works.reason ?? "a esa hora"}. Elige otro horario o a otro doctor.`,
      };
    }
  }
  // Tiempo de descanso de la clínica: en esa hora no hay citas.
  if (
    overlapsBreak(
      `${input.date}T${input.time}:00`,
      service.duration_minutes,
      data.org.break_start,
      data.org.break_end
    )
  ) {
    return {
      ok: false,
      error: `Ese horario choca con el tiempo de descanso de la clínica (${data.org.break_start}–${data.org.break_end}). Elige otro horario.`,
    };
  }
  // Última cita del día: la mañana no empieza después de las 12:00
  // y la tarde no después de las 17:00, para alcanzar a cerrar.
  if (
    startAfterLastAllowed(input.time, data.org.break_start, data.org.break_end)
  ) {
    return {
      ok: false,
      error:
        "La última cita de la mañana empieza a las 12:00 y la de la tarde a las 17:00. Elige otro horario.",
    };
  }
  const startISO = `${input.date}T${input.time}:00`;
  const start = new Date(startISO);
  const end = new Date(start.getTime() + service.duration_minutes * 60_000);
  const endISO = `${input.date}T${String(end.getHours()).padStart(2, "0")}:${String(
    end.getMinutes()
  ).padStart(2, "0")}:00`;
  const conflict = findConflict(
    startISO,
    service.duration_minutes,
    data.appointments,
    data.org.buffer_minutes,
    undefined,
    input.doctorId ?? null
  );
  if (conflict) return { ok: false, conflictWith: conflict };

  // Doctor con anticipo: la cita nace EN PAUSA, en cualquier canal
  // (en línea, por teléfono o por WhatsApp, todos pasan por aquí).
  // No se confirma ni bloquea el horario: la clínica primero revisa
  // los horarios del doctor, le propone unos al paciente y solo cuando
  // el paciente acepta se confirma (ver confirmAppointment).
  // Todavía no hay cobro en línea.
  const needsHold = !!doctor?.requires_deposit;

  let contact = data.contacts.find(
    (c) =>
      c.full_name.toLowerCase() === input.clientName.trim().toLowerCase() ||
      (input.clientPhone && c.phone === input.clientPhone)
  );
  if (!contact) {
    contact = {
      id: newId("ct"),
      organization_id: data.org.id,
      full_name: input.clientName.trim(),
      phone: input.clientPhone || null,
      email: null,
      last_visit: null,
      created_at: new Date().toISOString(),
    };
    data.contacts = [...data.contacts, contact];
  }
  const appointment: Appointment = {
    id: newId("apt"),
    organization_id: data.org.id,
    contact_id: contact.id,
    service_id: service.id,
    promoter_id: input.promoterId,
    doctor_id: input.doctorId ?? null,
    start_time: startISO,
    end_time: endISO,
    duration_minutes: service.duration_minutes,
    price: service.price,
    status: needsHold ? "on_hold" : "pending",
    source: input.source,
    notes: input.notes ?? null,
    proposed_times: null,
    whatsapp_confirmed: false,
    google_event_id: null,
    created_at: new Date().toISOString(),
  };
  data.appointments = [...data.appointments, appointment].sort((a, b) =>
    a.start_time.localeCompare(b.start_time)
  );
  saveStore(data);
  return { ok: true, appointment };
}

/** Reescribe el id de una cita local con su id de la nube (después
 *  de crearla por el link o de subirla en la migración). A partir de
 *  ahí, Confirmar/Cancelar/Check-in en el panel ya pegan contra la
 *  nube y disparan Google Calendar + WhatsApp + aviso al dueño. */
export function adoptCloudAppointmentId(
  data: StoreData,
  localId: string,
  cloudId: string
): StoreData {
  const next: StoreData = {
    ...data,
    appointments: data.appointments.map((a) =>
      a.id === localId ? { ...a, id: cloudId } : a
    ),
  };
  saveStore(next);
  return next;
}

/** Guarda el intento que chocó como cita en estado "conflict" (registro
 *  visible en Agenda, sin bloquear a otras citas y sin generar comisión). */
export function saveAsConflict(
  data: StoreData,
  input: NewAppointmentInput,
  conflictWith: Appointment
): Appointment {
  const service = data.services.find((s) => s.id === input.serviceId)!;
  const startISO = `${input.date}T${input.time}:00`;
  const start = new Date(startISO);
  const end = new Date(start.getTime() + service.duration_minutes * 60_000);
  const endISO = `${input.date}T${String(end.getHours()).padStart(2, "0")}:${String(
    end.getMinutes()
  ).padStart(2, "0")}:00`;
  let contact = data.contacts.find(
    (c) => c.full_name.toLowerCase() === input.clientName.trim().toLowerCase()
  );
  if (!contact) {
    contact = {
      id: newId("ct"),
      organization_id: data.org.id,
      full_name: input.clientName.trim(),
      phone: input.clientPhone || null,
      email: null,
      last_visit: null,
      created_at: new Date().toISOString(),
    };
    data.contacts = [...data.contacts, contact];
  }
  const appointment: Appointment = {
    id: newId("apt-conflict"),
    organization_id: data.org.id,
    contact_id: contact.id,
    service_id: service.id,
    promoter_id: input.promoterId,
    doctor_id: input.doctorId ?? null,
    start_time: startISO,
    end_time: endISO,
    duration_minutes: service.duration_minutes,
    price: service.price,
    status: "conflict",
    source: input.source,
    notes: `CONFLICTO: choca con ${contactName(data, conflictWith.contact_id)} ${fmtTime(conflictWith.start_time)}–${fmtTime(conflictWith.end_time)}.`,
    proposed_times: null,
    whatsapp_confirmed: false,
    google_event_id: null,
    created_at: new Date().toISOString(),
  };
  data.appointments = [...data.appointments, appointment].sort((a, b) =>
    a.start_time.localeCompare(b.start_time)
  );
  saveStore(data);
  return appointment;
}

/**
 * ¿Es la primera vez que viene este cliente?
 * Se calcula del historial del mismo contacto: es primera vez si no
 * tiene ninguna cita anterior (con hora de inicio anterior a esta) que
 * no esté cancelada ni en conflicto. No se inventa el dato: si el
 * cliente ya tuvo una cita antes, aunque fuera otro día, es que ya
 * había venido.
 */
export function isFirstVisit(data: StoreData, appt: Appointment): boolean {
  if (!appt.contact_id) return true;
  return !data.appointments.some(
    (a) =>
      a.id !== appt.id &&
      a.contact_id === appt.contact_id &&
      a.start_time < appt.start_time &&
      a.status !== "cancelled" &&
      a.status !== "conflict" &&
      // Una cita en pausa no es una visita: solo pidió cita y está
      // esperando a que la clínica la confirme.
      a.status !== "on_hold"
  );
}

/**
 * La clínica le propone horarios al paciente (cita en pausa).
 * Guarda el texto tal cual en la cita, en palabras normales.
 */
export function proposeTimes(
  data: StoreData,
  id: string,
  proposedTimes: string
): StoreData {
  const next: StoreData = {
    ...data,
    appointments: data.appointments.map((a) =>
      a.id === id ? { ...a, proposed_times: proposedTimes.trim() || null } : a
    ),
  };
  saveStore(next);
  return next;
}

/**
 * Confirma una cita que estaba en pausa (el paciente ya aceptó los
 * horarios propuestos). Antes de confirmar vuelve a revisar que el
 * horario siga libre para ese doctor: como la cita en pausa no
 * bloqueaba, otro paciente pudo tomar ese hueco mientras tanto.
 * Si ya está ocupado, NO se confirma y se devuelve con quién choca,
 * para que la clínica proponga otro horario.
 */
export function confirmAppointment(
  data: StoreData,
  id: string
): { ok: boolean; data: StoreData; conflictWith?: Appointment; error?: string } {
  const appt = data.appointments.find((a) => a.id === id);
  if (!appt) return { ok: false, data, error: "Cita no encontrada." };
  if (appt.status !== "on_hold") {
    return { ok: true, data: setStatus(data, id, "confirmed") };
  }
  const conflict = findConflict(
    appt.start_time,
    appt.duration_minutes,
    data.appointments,
    data.org.buffer_minutes,
    appt.id,
    appt.doctor_id
  );
  if (conflict) {
    return {
      ok: false,
      data,
      conflictWith: conflict,
      error: `Ese horario ya lo tomó ${contactName(data, conflict.contact_id)}. Propón otro horario.`,
    };
  }
  return { ok: true, data: setStatus(data, id, "confirmed") };
}

export function setStatus(
  data: StoreData,
  id: string,
  status: StatusType
): StoreData {
  const next: StoreData = {
    ...data,
    appointments: data.appointments.map((a) =>
      a.id === id ? { ...a, status } : a
    ),
  };
  saveStore(next);
  return next;
}

/** Marca si la tarjeta de la cita ya se reenvió al grupo de WhatsApp
 *  de promotores. Solo cambia la marca en el aparato: si la cita vive
 *  en la nube, el panel avisa al servidor aparte (notifyGroupNoticed)
 *  para que el teléfono y la laptop vean lo mismo tras sincronizar. */
export function setGroupNotified(
  data: StoreData,
  id: string,
  notified: boolean
): StoreData {
  const next: StoreData = {
    ...data,
    appointments: data.appointments.map((a) =>
      a.id === id ? { ...a, group_notified: notified } : a
    ),
  };
  saveStore(next);
  return next;
}

/** ¿La tarjeta de esta cita ya se reenvió al grupo? Sin marcar = pendiente. */
export function isGroupNotified(a: Appointment): boolean {
  return a.group_notified === true;
}

/** Marca que se pone en las notas cuando la fila del paciente se borra
 *  en la hoja de promotores: la cita NO se borra, solo queda para
 *  revisar (la promotora pudo borrar la celda por accidente). La pone
 *  el servidor (POST /api/sheets/notify-delete, que tiene su propia
 *  copia de este texto); el panel solo la muestra y la quita cuando
 *  Salvador ya revisó. */
export const REVIEW_MARK = "[Revisar: borrado en la hoja]";

/** ¿Esta cita quedó marcada para revisar porque se borró en la hoja?
 *  Se busca el prefijo, no el texto exacto, para que la insignia
 *  sobreviva a un cambio de redacción de la marca. */
export function isMarkedForReview(a: Appointment): boolean {
  return typeof a.notes === "string" && a.notes.includes("[Revisar:");
}

/** Cambia las notas de una cita en el aparato (p. ej. quitar la marca
 *  de revisión después de revisarla). La nube se actualiza aparte. */
export function setNotes(data: StoreData, id: string, notes: string | null): StoreData {
  const next: StoreData = {
    ...data,
    appointments: data.appointments.map((a) =>
      a.id === id ? { ...a, notes } : a
    ),
  };
  saveStore(next);
  return next;
}

/** Borra una cita del aparato (localStorage). No toca contactos ni
 *  servicios: solo desaparece la cita. Si la cita también vive en
 *  la nube, hay que borrarla allá con DELETE /api/appointments/delete
 *  antes o después; esta función solo quita la copia local. */
export function deleteAppointment(data: StoreData, id: string): StoreData {
  const next: StoreData = {
    ...data,
    appointments: data.appointments.filter((a) => a.id !== id),
  };
  saveStore(next);
  return next;
}
