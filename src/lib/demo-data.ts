// Datos de ejemplo de Vincimia Agenda — Org #1, una clínica dental.
// Antes este archivo sembraba doctores, servicios, citas, clientes y
// promotores de ejemplo en cada aparato nuevo. Salvador decidió
// 2026-11-28 borrarlos: los aparatos nuevos arrancan vacíos y los
// datos reales llegan de la nube. Las listas quedan vacías a
// propósito; los ids que tenían se conservan abajo para que la
// limpieza al cargar (cleanDemoSeedData en store.ts) pueda quitarlos
// de los almacenes viejos. La organización de ejemplo sí se conserva:
// es el valor inicial y se cambia en Ajustes, donde también se guarda
// en la nube.

import type {
  Appointment,
  Contact,
  Doctor,
  Organization,
  Promoter,
  Service,
} from "./types";

export const DEMO_ORG_ID = "11111111-1111-1111-1111-111111111111";

export function todayISO(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export const DEMO_ORG: Organization = {
  id: DEMO_ORG_ID,
  name: "Clínica Dental Sonrisa",
  slug: "clinica-sonrisa",
  buffer_minutes: 15,
  // Datos reales de la clínica piloto (Dentiplus Mexicali): son el
  // valor inicial y se cambian en Ajustes, donde también se guardan
  // en la nube. El nombre real viene de la nube al mezclar.
  address: "Plaza Pepys, Calz. Independencia y Blvd. López Mateos, 2do piso, Local 5, Mexicali",
  hours_text: "Lunes a Sábado 9:00 am a 6:00 pm",
  break_start: "14:00",
  break_end: "15:00",
  whatsapp_bot_enabled: false,
  // Confirmaciones de Vincimia activas por defecto (igual que en la nube).
  vincimia_confirmations_enabled: true,
  google_calendar_sync: false,
  connected_google_email: null,
  google_calendar_id: "primary",
  // Sin link inventado: el dueño lo pone en Dashboard → Reseñas.
  google_review_url: null,
  excel_webhook_secret: "demo-secreto-sheets-cambiar-en-supabase",
  created_at: new Date().toISOString(),
};

/** Ids de los datos de ejemplo que sembraba este archivo (migración
 *  001, mismos ids). Se identifican por id, no por nombre, porque
 *  los nombres varían entre versiones del seed: en el teléfono se
 *  ven como "Dra. Ana Pérez" o "Dr. Luis Gómez". */
export const DEMO_SEED_DOCTOR_IDS = [
  "a1111111-1111-1111-1111-111111111111",
  "a2222222-2222-2222-2222-222222222222",
  "a3333333-3333-3333-3333-333333333333",
  "a4444444-4444-4444-4444-444444444444",
  "a5555555-5555-5555-5555-555555555555",
];
export const DEMO_SEED_SERVICE_IDS = [
  "svc-consulta",
  "svc-limpieza",
  "svc-revision",
  "svc-ortodoncia",
];
export const DEMO_SEED_APPOINTMENT_IDS = [
  "apt-1",
  "apt-2",
  "apt-3",
  "apt-4",
  "apt-5",
];
export const DEMO_SEED_CONTACT_IDS = [
  "ct-roberto",
  "ct-laura",
  "ct-luis",
  "ct-sofia",
  "ct-mariana",
];
export const DEMO_SEED_PROMOTER_IDS = ["prom-carlos", "prom-ana"];

/** Listas vacías a propósito (ver arriba): ya no se siembra nada.
 *  Doctores de ejemplo que había antes: Dra. Ana López, Dr. Carlos
 *  Ruiz, Dra. María Torres, Dr. Jorge Sánchez, Dra. Lucía Fernández.
 *  Servicios: Consulta General, Valoración + Limpieza, Revisión
 *  Inicial, Control de Ortodoncia. Citas de ejemplo con el caso de
 *  conflicto del Documento Maestro (Laura Méndez 10:00 y Luis Soto
 *  10:15 se traslapaban). */
export const DEMO_DOCTORS: Doctor[] = [];
export const DEMO_SERVICES: Service[] = [];
export const DEMO_PROMOTERS: Promoter[] = [];
export const DEMO_CONTACTS: Contact[] = [];
export const DEMO_APPOINTMENTS: Appointment[] = [];
