// Reserva de citas dentro del chat (sin link) — núcleo compartido.
// La usan los 4 canales de Dentiplus: WhatsApp Flow, Messenger
// (webview), Instagram (conversacional) y TikTok (conversacional).
// Solo vive en rutas /api/* (service_role). Nada de esto se importa
// en el navegador.
//
// Reglas (decisión de Salvador 2026-12-07):
// - La cita nace PENDIENTE, sin doctor, sin evento de Google y sin
//   mensaje de confirmación de Vincimia (las confirmaciones están
//   APAGADAS desde 2026-11-28; Confirmafy es el único que confirma).
//   Al paciente solo se le dice en el chat que su solicitud quedó
//   registrada y que la clínica le confirma por WhatsApp.
// - Mismas reglas de horario que el agente de voz (server-voice.ts):
//   lun–sáb 09:00–18:00, comida 13:00–14:00, sin inicios después de
//   las 12:00 en la mañana ni de las 17:00 en la tarde, buffer de la
//   org, máximo 2 pacientes por horario (Paciente 1 y Paciente 2;
//   el 2º solo si el servicio dura 30 min o menos).
// - Servicios y precios de bienvenida: los únicos permitidos. El
//   nombre que se guarda es el nombre exacto del servicio en la
//   nube (verificado en vivo 2026-12-07 por /api/catalog/public).

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_POLICY,
  DEFAULT_PROMOTION,
  findOrCreateContact,
  insertCloudAppointment,
  resolveOrgBySlug,
  resolveService,
} from "./server-booking";
import {
  checkVoiceSlot,
  listBlockingForDay,
  consultarHuecos,
} from "./server-voice";
import { clinicWallISO } from "./clinic-time";
import { detectPhoneCountry } from "./phone";

export const CHAT_ORG_SLUG = "clinica-dentiplus";

/** Canales de reserva dentro del chat. */
export type ChatChannel =
  | "whatsapp_flow"
  | "messenger_webview"
  | "instagram_dm"
  | "tiktok_dm";

export const CHAT_CHANNEL_LABEL: Record<ChatChannel, string> = {
  whatsapp_flow: "WhatsApp",
  messenger_webview: "Messenger",
  instagram_dm: "Instagram",
  tiktok_dm: "TikTok",
};

/** Catálogo del formulario dentro del chat. `key` es lo que viaja en
 *  el Flow / en los botones; `cloudName` es el nombre exacto del
 *  servicio en Supabase (verificado en vivo). `label` es lo que ve
 *  el paciente. Siempre "Resina chica" y "Reconstrucción de muela",
 *  nunca los genéricos. */
export interface ChatService {
  key: string;
  label: string;
  cloudName: string;
  price: number;
  durationMinutes: number;
}

export const CHAT_SERVICES: ChatService[] = [
  {
    key: "valoracion",
    label: "Valoración · GRATIS",
    cloudName: "Valoracion",
    price: 0,
    durationMinutes: 30,
  },
  {
    key: "limpieza_profilaxis",
    label: "Limpieza Profilaxis · $250",
    cloudName: "Promo Limpieza profilaxis (pulido)",
    price: 250,
    durationMinutes: 30,
  },
  {
    key: "limpieza_profunda",
    label: "Limpieza Profunda · $350",
    cloudName: "Promo Limpieza Profunda (quita sarro)",
    price: 350,
    durationMinutes: 45,
  },
  {
    key: "resina_chica",
    label: "Resina chica · $250",
    cloudName: "Promo Caries chica, resina",
    price: 250,
    durationMinutes: 30,
  },
  {
    key: "reconstruccion",
    label: "Reconstrucción de muela · $400",
    cloudName: "Promo Reconstrucción de muela, con resina",
    price: 400,
    durationMinutes: 45,
  },
  {
    key: "brackets",
    label: "Brackets metálicos · $400/mes",
    cloudName: "Promo Mensualidad: Brackets metálicos",
    price: 400,
    durationMinutes: 60,
  },
];

export function chatServiceByKey(key: string): ChatService | null {
  return CHAT_SERVICES.find((s) => s.key === key) ?? null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Fecha "YYYY-MM-DD" de hoy en hora de pared de Mexicali. */
export function todayClinic(): string {
  return clinicWallISO(new Date().toISOString()).slice(0, 10);
}

/** 0 = domingo, …, 6 = sábado. */
export function weekdayOf(fecha: string): number {
  return new Date(`${fecha}T12:00:00`).getDay();
}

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

/** "2026-12-08" → "lunes 8 de diciembre". */
export function fechaEnPalabras(fecha: string): string {
  const dia = Number(fecha.slice(8, 10));
  const mes = MESES[Number(fecha.slice(5, 7)) - 1];
  return `${DIAS[weekdayOf(fecha)]} ${dia} de ${mes}`;
}

/** "11:00" → "11:00 a. m."; "14:30" → "2:30 p. m." */
export function horaEnPalabras(hhmm: string): string {
  const h = Number(hhmm.slice(0, 2));
  const m = hhmm.slice(3, 5);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const sufijo = h < 12 ? "a. m." : "p. m.";
  return `${h12}:${m} ${sufijo}`;
}

/** Próximos días con clínica abierta (lun–sáb), para los botones
 *  de día. Empieza mañana; hoy solo si todavía quedan huecos. */
export function proximosDias(cantidad = 7): { fecha: string; etiqueta: string }[] {
  const out: { fecha: string; etiqueta: string }[] = [];
  const d = new Date(`${todayClinic()}T12:00:00`);
  // Hoy se incluye: los huecos se filtran por hora al consultar.
  while (out.length < cantidad) {
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const wd = d.getDay();
    if (wd !== 0) {
      const etiqueta =
        iso === todayClinic()
          ? "hoy"
          : `${["dom", "lun", "mar", "mié", "jue", "vie", "sáb"][wd]} ${d.getDate()} ${["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"][d.getMonth()]}`;
      out.push({ fecha: iso, etiqueta });
    }
    d.setDate(d.getDate() + 1);
  }
  return out;
}

export interface FreeSlot {
  horaInicio: string;
  horaFin: string;
  lugar: 1 | 2;
}

/** Horarios libres para un día y un servicio (máximo 5, ordenados).
 *  Reutiliza consultarHuecos del motor de voz: mismas reglas de
 *  descanso, última cita y Paciente 1/2. */
export async function freeSlotsForDay(
  supabase: SupabaseClient,
  fecha: string,
  serviceKey: string
): Promise<{ ok: true; huecos: FreeSlot[] } | { ok: false; mensaje: string }> {
  const service = chatServiceByKey(serviceKey);
  if (!service) return { ok: false, mensaje: "No reconocí ese tratamiento." };
  if (!DATE_RE.test(fecha)) {
    return { ok: false, mensaje: "No entendí la fecha." };
  }
  if (fecha < todayClinic()) {
    return { ok: false, mensaje: "Esa fecha ya pasó." };
  }
  if (weekdayOf(fecha) === 0) {
    return {
      ok: false,
      mensaje: "El domingo la clínica está cerrada. Elige un día entre lunes y sábado.",
    };
  }
  const res = await consultarHuecos(supabase, fecha, service.cloudName, "cualquiera");
  if (!res.ok) return { ok: false, mensaje: res.mensaje };
  return {
    ok: true,
    huecos: res.huecos.map((h) => ({
      horaInicio: h.hora_inicio,
      horaFin: h.hora_fin,
      lugar: h.lugar,
    })),
  };
}

export interface ChatBookingInput {
  orgSlug?: string;
  source: ChatChannel;
  /** Nombre completo del paciente. */
  fullName: string;
  /** Teléfono en internacional sin "+" (puede ser null en IG/TikTok). */
  phone: string | null;
  phoneCountry?: "MX" | "US";
  serviceKey: string;
  date: string;
  time: string;
  /** Clave de idempotencia (flow_token, sender+slot, etc.): si la
   *  misma solicitud llega dos veces, se devuelve la cita ya creada
   *  en vez de duplicarla. */
  idempotencyKey: string;
}

export type ChatBookingResult =
  | {
      ok: true;
      citaId: string;
      fecha: string;
      horaInicio: string;
      servicio: string;
      precio: number;
      lugar: 1 | 2;
      duplicada: boolean;
    }
  | { ok: false; motivo: "ocupado" | "descanso" | "ultima_cita" | "fecha_pasada" | "cerrado" | "datos"; mensaje: string };

function isCheckViolation(message: string): boolean {
  return /check|23514|constraint/i.test(message);
}

/** Crea la cita pendiente desde un chat (Flow, webview o DM).
 *  Re-verifica el hueco en el momento de crear: alguien pudo ocupar
 *  el lugar entre la consulta y la reserva. Nunca crea evento de
 *  Google ni manda confirmación: eso sigue apagado por decisión de
 *  Salvador (Confirmafy confirma). */
export async function createChatAppointment(
  supabase: SupabaseClient,
  input: ChatBookingInput
): Promise<ChatBookingResult> {
  const nombre = input.fullName.trim();
  const telefono = (input.phone ?? "").trim();
  const fecha = input.date.trim();
  const horaInicio = input.time.trim();
  const service = chatServiceByKey(input.serviceKey);
  if (!nombre || !service || !DATE_RE.test(fecha) || !TIME_RE.test(horaInicio)) {
    return {
      ok: false,
      motivo: "datos",
      mensaje: "Me falta el nombre, el tratamiento, la fecha o la hora para registrarla.",
    };
  }
  if (fecha < todayClinic()) {
    return { ok: false, motivo: "fecha_pasada", mensaje: "Esa fecha ya pasó. Elige otro día." };
  }
  if (weekdayOf(fecha) === 0) {
    return {
      ok: false,
      motivo: "cerrado",
      mensaje: "El domingo la clínica está cerrada. Elige un día entre lunes y sábado.",
    };
  }
  const org = await resolveOrgBySlug(supabase, input.orgSlug ?? CHAT_ORG_SLUG);
  if (!org) {
    return { ok: false, motivo: "datos", mensaje: "No pude registrarla ahorita. Inténtalo de nuevo." };
  }
  const resolved = await resolveService(supabase, org.id, service.cloudName);
  const startISO = `${fecha}T${horaInicio}:00`;
  const existing = await listBlockingForDay(supabase, org, fecha);

  // 1) Idempotencia: misma solicitud dos veces → la cita ya creada.
  const key = input.idempotencyKey.trim();
  if (key) {
    const { data } = await supabase
      .from("appointments")
      .select("id, start_time, price, notes")
      .eq("organization_id", org.id)
      .gte("start_time", `${fecha}T00:00:00-08:00`)
      .lte("start_time", `${fecha}T23:59:59-08:00`);
    const hit = (data ?? []).find((a) =>
      ((a as { notes?: string | null }).notes ?? "").includes(`[chat_key:${key}]`)
    ) as { id: string; start_time: string; price: number; notes: string | null } | undefined;
    if (hit) {
      const horaGuardada = clinicWallISO(hit.start_time).slice(11, 16);
      const lugar = /\[patient_slot:2\]/.test(hit.notes ?? "") ? 2 : 1;
      return {
        ok: true,
        citaId: hit.id,
        fecha,
        horaInicio: horaGuardada,
        servicio: service.label,
        precio: Number(hit.price ?? service.price),
        lugar,
        duplicada: true,
      };
    }
  }

  // 2) Re-verificar el hueco en el momento de crear.
  const slot = checkVoiceSlot(existing, org, startISO, resolved.duration_minutes);
  if (!slot.ok) {
    return {
      ok: false,
      motivo: slot.motivo,
      mensaje:
        slot.motivo === "descanso"
          ? "Ese horario cae en la hora de comida de la clínica, de 1 a 2 de la tarde. Elige otro horario."
          : slot.motivo === "ultima_cita"
            ? "La última cita de la mañana empieza a las 12:00 y la de la tarde a las 17:00. Elige otro horario."
            : "Ese horario se acaba de ocupar. Elige otro horario.",
    };
  }

  // 3) Contacto y cita pendiente.
  const contactId = await findOrCreateContact(
    supabase,
    org.id,
    nombre,
    telefono || null,
    input.phoneCountry ?? detectPhoneCountry(telefono)
  );
  const lugar = slot.lugar;
  const notes =
    `Póliza: ${DEFAULT_POLICY} · Promoción: ${DEFAULT_PROMOTION} · ` +
    `Reservó por chat (${CHAT_CHANNEL_LABEL[input.source]}). [patient_slot:${lugar}]` +
    (key ? ` [chat_key:${key}]` : "");
  const insert = async (source: string) =>
    insertCloudAppointment(supabase, {
      organizationId: org.id,
      contactId,
      serviceId: resolved.id,
      doctorId: null,
      startISO,
      durationMinutes: resolved.duration_minutes,
      price: resolved.price,
      status: "pending",
      source,
      notes,
    });
  let saved = await insert(input.source);
  if ("error" in saved && isCheckViolation(saved.error)) {
    // La migración 013 todavía no amplió el CHECK de source en la
    // base: se guarda como whatsapp_bot (valor ya permitido) y el
    // canal real queda en las notas. Cuando se aplique la 013, el
    // source específico se guarda tal cual.
    saved = await insert("whatsapp_bot");
  }
  if ("error" in saved) {
    return { ok: false, motivo: "datos", mensaje: "No pude registrarla ahorita. Inténtalo de nuevo." };
  }
  return {
    ok: true,
    citaId: saved.id,
    fecha,
    horaInicio,
    servicio: service.label,
    precio: resolved.price,
    lugar,
    duplicada: false,
  };
}

/** Texto corto de confirmación de registro (no es confirmación de
 *  cita: la clínica confirma después por WhatsApp). */
export function buildRegistroMessage(input: {
  servicio: string;
  fecha: string;
  horaInicio: string;
  conWhatsApp: boolean;
}): string {
  return (
    `¡Listo! Tu solicitud quedó registrada: ${input.servicio}, ` +
    `${fechaEnPalabras(input.fecha)} a las ${horaEnPalabras(input.horaInicio)}. ` +
    (input.conWhatsApp
      ? "La clínica te confirma por WhatsApp."
      : "La clínica te confirma por aquí.")
  );
}

// ---------------------------------------------------------------------------
// Estado de la conversación (Instagram / TikTok, pasos del bot).
// Tabla chat_booking_states (migración 013). Si la tabla todavía no
// existe, las funciones devuelven null/false y el llamador cae al
// pase a WhatsApp (comportamiento actual) en vez de romperse.
// ---------------------------------------------------------------------------

export type BookingStep = "servicio" | "dia" | "hora" | "nombre" | "telefono";

export interface BookingState {
  paso: BookingStep;
  servicio?: string;
  fecha?: string;
  hora?: string;
  nombre?: string;
}

function stateTableMissing(error: unknown): boolean {
  const msg = String(
    (error as { message?: string })?.message ??
      (error as { code?: string })?.code ??
      error ??
      ""
  );
  return /42P01|PGRST205|chat_booking_states.*(not exist|does not exist)|relation .* does not exist/i.test(
    msg
  );
}

export async function getBookingState(
  supabase: SupabaseClient,
  organizationId: string,
  channel: "instagram_dm" | "tiktok_dm" | "messenger_webview",
  senderId: string
): Promise<{ state: BookingState | null; tableMissing: boolean }> {
  const { data, error } = await supabase
    .from("chat_booking_states")
    .select("state")
    .eq("organization_id", organizationId)
    .eq("channel", channel)
    .eq("sender_id", senderId)
    .maybeSingle();
  if (error) {
    if (stateTableMissing(error)) return { state: null, tableMissing: true };
    return { state: null, tableMissing: false };
  }
  if (!data) return { state: null, tableMissing: false };
  return { state: (data as { state: BookingState }).state ?? null, tableMissing: false };
}

export async function saveBookingState(
  supabase: SupabaseClient,
  organizationId: string,
  channel: "instagram_dm" | "tiktok_dm" | "messenger_webview",
  senderId: string,
  state: BookingState
): Promise<boolean> {
  const { error } = await supabase.from("chat_booking_states").upsert(
    {
      organization_id: organizationId,
      channel,
      sender_id: senderId,
      state,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "organization_id,channel,sender_id" }
  );
  if (error) return false;
  return true;
}

export async function clearBookingState(
  supabase: SupabaseClient,
  organizationId: string,
  channel: "instagram_dm" | "tiktok_dm" | "messenger_webview",
  senderId: string
): Promise<void> {
  await supabase
    .from("chat_booking_states")
    .delete()
    .eq("organization_id", organizationId)
    .eq("channel", channel)
    .eq("sender_id", senderId);
}
