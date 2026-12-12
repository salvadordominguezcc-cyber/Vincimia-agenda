// Bot unificado de Vincimia Agenda — SOLO SERVIDOR.
// Decisión de Salvador (2026-11-26): UN SOLO BOT, SIN promotores
// virtuales. Solo importa el canal (WhatsApp / Messenger / Instagram),
// no qué promotor mandó al paciente. Este es el cerebro de ese bot:
// Groq primero, luego DeepSeek, con respaldo local marcado como demo
// ("sin conexión a la IA"). Lo usan los webhooks de Messenger e
// Instagram (src/lib/meta-channels.ts). Nunca se importa desde un
// componente del navegador: aquí se leen las llaves.
//
// Reglas de contenido (no se inventa nada):
// - Todo en español. Nada de texto ni voz en inglés.
// - Precios de bienvenida SOLO para clientes de primera vez (Foto 1,
//   flyer de Promociones de Bienvenida): Valoración $0, Limpieza
//   Profilaxis $250, Limpieza Profunda $350, Resina chica $250,
//   Reconstrucción de muela $400, Brackets metálicos $400 al mes.
//   Blanqueamiento, implantes, extracción,
//   coronas, prótesis y endodoncia NO tienen precio: se dice
//   "pregunta por tu precio", nunca se inventa uno.
// - Instalación de brackets completa $2,200 (superior $1,100 +
//   inferior $1,100): precio real, NO es promoción de bienvenida;
//   el bot lo sabe cuando preguntan por la instalación.
// - Póliza Particular: sin costo de activación ($0); beneficios:
//   descuentos en tratamientos hasta 50 %, garantías, pagos en
//   abonos en tratamientos mayores y consultas sin costo durante
//   1 año. La valoración sin costo se activa SOLO al asistir y
//   registrarse (como Particular o con otra póliza).

import { sendBookingLink } from "./whatsapp";

/** WhatsApp único del consultorio: ahí caen los 3 canales.
 *  wa.me usa el número sin "+" ni espacios. */
export const WHATSAPP_CLINICA = {
  display: "+52 663 328 0701",
  /** Número para wa.me (código de país + número, sin "+"). */
  wa: "526633280701",
} as const;

/** Precios de bienvenida, solo para clientes de primera vez.
 *  Los 6 servicios del flyer, SEPARADOS (fuente de verdad: flyer
 *  de Promociones de Bienvenida). Limpieza Profilaxis y Resina
 *  chica son DOS servicios distintos (corrección de Salvador
 *  2026-12-07): nunca se juntan en una sola opción. Cada uno va en
 *  su propio renglón, y al agendar son servicios separados del
 *  catálogo (limpieza_profilaxis y resina_chica). Etiquetas
 *  decididas 2026-12-06: "Resina chica" y "Reconstrucción de
 *  muela". La Valoración va primera, $0: evaluación inicial
 *  completa, sin costo. */
export const WELCOME_PRICES: { name: string; price: number }[] = [
  { name: "Valoración", price: 0 },
  { name: "Limpieza Profilaxis", price: 250 },
  { name: "Limpieza Profunda", price: 350 },
  { name: "Resina chica", price: 250 },
  { name: "Reconstrucción de muela", price: 400 },
  { name: "Brackets metálicos (al mes)", price: 400 },
];

export function welcomePricesText(): string {
  return WELCOME_PRICES.map((p) => `${p.name} $${p.price.toLocaleString("es-MX")}`).join("\n");
}

/** Dirección, horario y mapa reales de la clínica (los mismos del
 *  panel y de la reserva). El cerebro NO los inventa: están aquí,
 *  y el prompt de la IA los lleva para poder contestar "ubicación". */
export const CLINIC_ADDRESS =
  "Plaza Pepys, Calz. Independencia y Blvd. López Mateos, 2do piso, Local 5, Mexicali, Baja California";
export const CLINIC_HOURS = "Lunes a sábado, 9:00 a. m. a 6:00 p. m";
export const CLINIC_MAPS_URL = "https://maps.google.com/?q=32.63685,-115.46605";

/** Menú fijo del bot (opciones 1-4). Antes no existía en código:
 *  la IA lo improvisaba en el saludo y un "1" no tenía respuesta
 *  fija en ningún lado. Ahora el menú vive aquí: el saludo lo
 *  muestra tal cual y "1"-"4" se contestan con menuReply. */
export const MENU_TEXT =
  "Elige una opción:\n1. Valoración gratis\n2. Precios de bienvenida\n3. Póliza Particular\n4. Ubicación y horarios";

/** URL pública de reserva de la organización. */
export function bookingUrl(org: { slug: string }, siteUrl?: string): string {
  const base =
    siteUrl?.replace(/\/$/, "") ||
    process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") ||
    "https://vincimia-agenda.pages.dev";
  return `${base}/reserva/${org.slug}`;
}

// ---------------------------------------------------------------------------
// Pase a WhatsApp (el bot unificado pasa al paciente al WhatsApp único
// del consultorio, sin código de promotor: solo importa el canal).
// ---------------------------------------------------------------------------

export interface Handoff {
  /** Link wa.me al WhatsApp único, con el mensaje ya escrito. */
  url: string;
  /** Texto prellenado del mensaje. */
  message: string;
}

export function buildHandoff(
  channelLabel: string,
  opts?: { treatment?: string | null; patientName?: string | null }
): Handoff {
  const lines = [
    `Hola, vengo de ${channelLabel}.`,
    "Quiero agendar una cita.",
  ];
  if (opts?.treatment) lines.push(`Tratamiento: ${opts.treatment}.`);
  if (opts?.patientName) lines.push(`Mi nombre es ${opts.patientName}.`);
  const message = lines.join(" ");
  return {
    url: `https://wa.me/${WHATSAPP_CLINICA.wa}?text=${encodeURIComponent(message)}`,
    message,
  };
}

/**
 * Plantilla de información para la cita: lo que se le manda al
 * paciente por WhatsApp al confirmar. No inventa precios ni horarios:
 * los horarios se confirman al reservar en el link. También es el
 * texto de respaldo de sendBookingLinkToPatient cuando la plantilla
 * link_reserva todavía no está aprobada en Meta.
 */
export function buildInfoCita(
  org: { name: string; slug: string },
  opts?: { treatment?: string | null; patientName?: string | null; siteUrl?: string }
): string {
  const nombre = opts?.patientName ? `Hola ${opts.patientName}, te` : "Te";
  return (
    `${nombre} mando la información para tu cita en ${org.name}:\n` +
    `• Reserva en línea: ${bookingUrl(org, opts?.siteUrl)}\n` +
    `• Tratamiento: ${opts?.treatment ?? "por confirmar"}\n` +
    `• Precios de bienvenida, solo para clientes de primera vez: ${welcomePricesText()}. Otros tratamientos: pregunta por tu precio.\n` +
    `• Póliza particular: sin costo de activación. La valoración sin costo se activa al asistir y registrarte.\n` +
    `• Si el doctor pide anticipo, tu cita queda en pausa hasta confirmar los horarios; todavía no hay cobro en línea.`
  );
}

/**
 * Manda el link de reserva al paciente por WhatsApp: primero como
 * botón "Agendar cita" dentro de la plantilla link_reserva (llega
 * siempre, también fuera de la ventana de 24 horas); si la plantilla
 * todavía no existe o no está aprobada en Meta, manda el texto con
 * el link (buildInfoCita) para que igual reciba cómo agendar.
 * Es la ruta de envío del link del bot unificado: la usa el cableado
 * del webhook de WhatsApp cuando el bot contesta ahí.
 */
export async function sendBookingLinkToPatient(
  to: string,
  org: { name: string; slug: string },
  opts?: { patientName?: string | null; siteUrl?: string }
): Promise<{ messageId: string; via: "template" | "text" }> {
  const firstName = opts?.patientName?.trim().split(/\s+/)[0] ?? null;
  return sendBookingLink(to, {
    firstName,
    fallbackText: buildInfoCita(org, opts),
  });
}

// ---------------------------------------------------------------------------
// Intención de agendar (detección simple por palabras, sin IA).
// ---------------------------------------------------------------------------

export function detectaIntencionCita(message: string): boolean {
  const m = message
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  // Un "sí" solito es la respuesta al "¿Quieres que te mande el link?".
  if (
    /^(si|claro( que si)?|va|orale|dale|perfecto|de acuerdo|sale|simon)(,? por favor)?[.!?]*$/.test(
      m.trim()
    )
  ) {
    return true;
  }
  return /cita|agend|reserv|quiero ir|apartar|cuando puedo|disponib|me anoto|apuntame|apuntarme/.test(
    m
  );
}

// ---------------------------------------------------------------------------
// Respuestas locales (modo demo, "sin conexión a la IA").
// Se usan cuando no hay llaves de Groq/DeepSeek, o si la IA falla.
// Van marcadas como demo en la respuesta: nunca se hacen
// pasar por una conexión real.
// ---------------------------------------------------------------------------

export interface DemoReply {
  reply: string;
  wantsBooking: boolean;
}

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

function preciosReply(): string {
  return (
    `Estos son los precios de bienvenida, solo para clientes de primera vez:\n` +
    WELCOME_PRICES.map(
      (p) => `• ${p.name} $${p.price.toLocaleString("es-MX")}`
    ).join("\n") +
    `\n\nTambién: endodoncia, blanqueamiento, implantes, extracciones, coronas y prótesis. Pregunta por tu precio.\n\n` +
    `¿Quieres que te ayude a agendar?`
  );
}

function polizaReply(): string {
  return (
    `Con la póliza particular no pagas costo de activación ($0).\n\n` +
    `Te da:\n` +
    `• Descuentos en tratamientos hasta 50%\n` +
    `• Garantías\n` +
    `• Pagos en abonos en tratamientos mayores\n` +
    `• Consultas sin costo durante 1 año\n\n` +
    `Se activa viniendo al consultorio y registrándote, abriendo tu expediente con nosotros. ` +
    `La valoración sin costo se activa al asistir y registrarte.\n\n` +
    `¿Quieres que te ayude a agendar tu valoración?`
  );
}

function ubicacionReply(): string {
  return (
    `Estamos en ${CLINIC_ADDRESS}.\n` +
    `Horario: ${CLINIC_HOURS}.\n` +
    `Mapa: ${CLINIC_MAPS_URL}\n\n` +
    `¿Quieres que te ayude a agendar tu cita?`
  );
}

export interface MenuReply {
  reply: string;
  /** true solo para la opción 1 (valoración): el llamador abre el
   *  mecanismo de reserva (Flow/link/webview/conversacional). */
  wantsBooking: boolean;
}

/** Respuestas fijas del menú (1-4), de ubicación, de horario y de
 *  intención de agendar ("agendar", "quiero cita", "sí" solo...).
 *  Se contestan ANTES de llamar a la IA: son inmediatas, no
  // dependen de Groq/DeepSeek y no se inventan. Devuelve null si el
 *  mensaje no es del menú: el llamador sigue con el cerebro.
 *  "donde es mi cita" NO es ubicación de la clínica: se devuelve
 *  null para que lo atienda quien conoce la cita del paciente. */
export function menuReply(message: string, orgName: string): MenuReply | null {
  const m = norm(message).trim();
  // Saludos: se contestan con el saludo fijo + MENU_TEXT, ANTES de
  // llamar a la IA. Antes no existía esta rama: un "hola" caía en
  // la IA, que improvisaba su propio menú (el viejo: "Limpieza $250
  // / Resina $250" en una sola opción) y a veces no contestaba.
  if (/^(hola|buenos dias|buenas tardes|buenas noches|buen dia|que tal|saludos|hey|buenas)\b/.test(m)) {
    return {
      reply:
        `¡Hola! Soy el bot de ${orgName}. ¿En qué te ayudo?\n\n` +
        `${MENU_TEXT}\n\n` +
        `O escríbeme lo que necesitas.`,
      wantsBooking: false,
    };
  }
  const digit = /^([1-4])[.)]?$/.exec(m)?.[1];
  if (digit) {
    if (digit === "1") {
      return {
        reply:
          `¡Perfecto! La valoración es sin costo y se activa al asistir y registrarte en el consultorio. ` +
          `Te ayudo a agendarla aquí mismo.`,
        wantsBooking: true,
      };
    }
    if (digit === "2") return { reply: preciosReply(), wantsBooking: false };
    if (digit === "3") return { reply: polizaReply(), wantsBooking: false };
    return { reply: ubicacionReply(), wantsBooking: false };
  }
  if (/^(0|menu|menú|inicio|opciones)$/.test(m)) {
    return {
      reply: `¡Hola! Soy el bot de ${orgName}. ${MENU_TEXT}`,
      wantsBooking: false,
    };
  }
  // Preguntas sobre SU propia cita (fecha/hora): no son ubicación,
  // horario ni intención de agendar. Se devuelve null para que las
  // atienda quien conoce la cita del paciente (el webhook). Cubre
  // "mi cita", "mi horario", "tengo cita" y las preguntas "donde
  // es / cuando es / que día es mi cita": todas llevan "mi cita"
  // o "tengo cita", y la exclusión va ANTES de la rama de agendar
  // para que "tengo cita" no se confunda con querer agendar.
  if (/mi cita|mi horario|tengo cita|donde es mi cita|cuando es mi cita|que dia es mi cita/.test(m)) return null;
  // Intención de agendar: se contesta al instante con texto fijo y
  // wantsBooking: true, sin depender de Groq/DeepSeek (igual que hoy
  // hace el "1"). Va después de los saludos, de los dígitos 1-4,
  // del 0/menú y de la exclusión de "mi cita". Un "sí / claro / va"
  // solo es la respuesta al "¿Quieres que te ayude a agendar?".
  if (
    /^(si|claro( que si)?|va)(,? por favor)?[.!?]*$/.test(m) ||
    /agendar|reservar|quiero (una )?cita/.test(m)
  ) {
    return {
      reply: `¡Perfecto! Te ayudo a agendar tu cita.`,
      wantsBooking: true,
    };
  }
  if (
    /ubicaci|direccion|donde queda|donde estan|donde es|como llego|mapa|como llegar/.test(
      m
    )
  ) {
    return { reply: ubicacionReply(), wantsBooking: false };
  }
  if (/horario|a que hora abren|cuando abren|a que hora cierran|horas de atencion/.test(m)) {
    return {
      reply:
        `Nuestro horario es ${CLINIC_HOURS.toLowerCase()}.\n` +
        `Estamos en ${CLINIC_ADDRESS}.`,
      wantsBooking: false,
    };
  }
  return null;
}

export function demoReply(message: string, orgName: string): DemoReply {
  const m = norm(message);

  // El menú y la ubicación se contestan fijos, antes que nada.
  const menu = menuReply(message, orgName);
  if (menu) return menu;

  if (/^(hola|buenos|buenas|que tal|saludos|hey)\b/.test(m.trim())) {
    return {
      reply:
        `¡Hola! Soy el bot de ${orgName}. ¿En qué te ayudo?\n\n` +
        `${MENU_TEXT}\n\n` +
        `O escríbeme lo que necesitas.`,
      wantsBooking: false,
    };
  }
  if (/poliza|membres|afiliar/.test(m)) {
    return {
      reply: polizaReply(),
      wantsBooking: false,
    };
  }
  if (/valoraci|consulta gratis|sin costo|gratis/.test(m)) {
    return {
      reply:
        `La valoración es sin costo y se activa al asistir y registrarte en el consultorio, ` +
        `como póliza particular o con otra póliza.\n\n` +
        `¿Te mando el link para agendarla? Ahí te llega la información de tu cita.`,
      wantsBooking: false,
    };
  }
  if (/precio|costo|cuanto|cuesta|limpieza|resina|reconstrucci|endodoncia|blanqueamiento|implante|extracci|corona|protesis|ortodoncia|bracket/.test(m)) {
    return {
      reply: preciosReply(),
      wantsBooking: false,
    };
  }
  if (/gracias/.test(m)) {
    return {
      reply:
        `¡De nada! Aquí estoy para lo que necesites. Cuando quieras agendar, ` +
        `te paso a WhatsApp y te mandamos la información de tu cita.`,
      wantsBooking: false,
    };
  }
  // Un "sí" solito es la respuesta al "¿Quieres que te ayude a agendar?".
  // El mecanismo (Flow, link, webview o conversacional) lo pone el
  // llamador; aquí solo se dice que sí se agenda.
  if (
    /^(s[ií]|claro( que s[ií])?|va|[oó]rale|dale|perfecto|de acuerdo|sale|sim[oó]n)(,? por favor)?[.!?]*$/.test(
      message.trim().toLowerCase()
    )
  ) {
    return {
      reply: `¡Perfecto! Te ayudo a agendar tu cita.`,
      wantsBooking: true,
    };
  }
  if (detectaIntencionCita(message)) {
    return {
      reply:
        `¡Perfecto! Te ayudo a agendar tu cita. ` +
        `Solo necesito tu nombre y qué tratamiento quieres.`,
      wantsBooking: true,
    };
  }
  return {
    reply:
      `¡Hola! Soy el bot de ${orgName}.\n\n` +
      `Te puedo explicar las promociones de bienvenida y cómo obtenerlas con la póliza particular, ` +
      `o ayudarte a agendar tu valoración sin costo.\n\n¿Qué tratamiento te interesa?`,
    wantsBooking: false,
  };
}

// ---------------------------------------------------------------------------
// Cerebro de IA (Groq primero, luego DeepSeek; decisión de
// Salvador 2026-12-11, igual que Vincimia Bot). Sin llaves o si la
// IA falla, el llamador usa las respuestas locales y marca modo
// demo. Nunca contestan dos modelos a la vez: se intenta en orden
// y gana el primero que responda. Si falta GROQ_API_KEY en
// Cloudflare, la cadena degrada a DeepSeek/demo sin romperse.
// ---------------------------------------------------------------------------

export type AiModo = "ia-groq" | "ia-deepseek" | "ia-gemini" | "demo";

/** ¿Hay al menos una llave de IA configurada en el servidor? */
export function aiConfigured(): boolean {
  return Boolean(
    process.env.GROQ_API_KEY?.trim() ||
      process.env.DEEPSEEK_API_KEY?.trim()
  );
}

/** Modelos de la cadena (los mismos que Vincimia Bot). */
const GROQ_MODEL = "openai/gpt-oss-120b";
// deepseek-flash es el modelo barato vigente (deepseek-chat se
// retiró en julio 2026); DEEPSEEK_MODEL opcional lo puede cambiar.
const DEEPSEEK_MODEL =
  process.env.DEEPSEEK_MODEL?.trim() || "deepseek-flash";

function systemPrompt(orgName: string): string {
  return [
    `Eres el bot de ${orgName} (Dentiplus Mexicali - Clínica Dental).`,
    "Hablas SOLO en español. Nada de texto en inglés.",
    "Tus respuestas son cortas (máximo 3 frases) y siempre terminan con una pregunta o con la invitación a seguir por WhatsApp para agendar.",
    "Cuando des precios o una lista, pon un renglón por cada uno, no todo junto en un párrafo.",
    `Precios de bienvenida, SOLO para clientes de primera vez: ${welcomePricesText()}.`,
    "Para cualquier otro tratamiento (blanqueamiento, implantes, extracción, coronas, prótesis, endodoncia, ortodoncia) NO inventes precio: di 'pregunta por tu precio'.",
    "Póliza particular: sin costo de activación ($0); beneficios: descuentos en tratamientos hasta 50%, garantías, pagos en abonos en tratamientos mayores y consultas sin costo durante 1 año.",
    "La valoración sin costo se activa SOLO cuando el paciente asiste y se registra en el consultorio (como póliza particular o con otra póliza). Nunca prometas la valoración gratis sin ese registro.",
    "Si el paciente quiere agendar, pídele su nombre y el tratamiento, y dile que lo pasarás al WhatsApp del consultorio para mandarle la información de su cita.",
    `Menú fijo cuando te saluden (no inventes otro):\n1. Valoración gratis\n2. Precios de bienvenida\n3. Póliza Particular\n4. Ubicación y horarios.`,
    "Si el paciente contesta solo con un número del 1 al 4, responde según ese menú: 1 es la valoración gratis, 2 son los precios de bienvenida, 3 es la póliza particular, 4 es la ubicación y el horario.",
    `Dirección de la clínica: ${CLINIC_ADDRESS}. Horario: ${CLINIC_HOURS}. Si preguntan dónde queda, la ubicación o el horario, da esa dirección y ese horario.`,
    "Nunca inventes horarios, doctores ni precios.",
  ].join("\n");
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  ms = 20000
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function tryDeepSeek(
  systemText: string,
  message: string
): Promise<string | null> {
  const key = process.env.DEEPSEEK_API_KEY?.trim();
  if (!key) return null;
  try {
    const res = await fetchWithTimeout(
      "https://api.deepseek.com/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: DEEPSEEK_MODEL,
          temperature: 0.6,
          // El modo de razonamiento viene prendido: con 300 tokens
          // la respuesta puede salir vacía.
          max_tokens: 1000,
          messages: [
            { role: "system", content: systemText },
            { role: "user", content: message },
          ],
        }),
      },
      10000
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    return json.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  }
}

async function tryGroq(
  systemText: string,
  message: string
): Promise<string | null> {
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key) return null;
  try {
    const res = await fetchWithTimeout(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: GROQ_MODEL,
          temperature: 0.6,
          // gpt-oss razona antes de contestar: con 300 tokens la
          // respuesta puede salir vacía (igual que en Vincimia Bot).
          max_tokens: 1000,
          messages: [
            { role: "system", content: systemText },
            { role: "user", content: message },
          ],
        }),
      },
      10000
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    return json.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Responde con IA: Groq primero, luego DeepSeek. Devuelve null si
 * no hay llaves o si la IA falló:
 * el llamador cae a la respuesta local (modo demo).
 */
export async function replyWithAI(
  orgName: string,
  message: string
): Promise<{ reply: string; modo: Exclude<AiModo, "demo"> } | null> {
  const groq = await tryGroq(systemPrompt(orgName), message);
  if (groq) return { reply: groq, modo: "ia-groq" };
  const deepseek = await tryDeepSeek(systemPrompt(orgName), message);
  if (deepseek) return { reply: deepseek, modo: "ia-deepseek" };
  return null;
}

/** Igual que replyWithAI pero con un system prompt propio (resumen
 *  de conversación, sugerencia de respuesta). Devuelve null si no
 *  hay llaves o si la IA falló: el llamador cae a la versión local. */
export async function aiChatWithPrompt(
  systemText: string,
  message: string,
  ms = 12000
): Promise<{ reply: string; modo: Exclude<AiModo, "demo"> } | null> {
  const timeout = new Promise<null>((resolve) =>
    setTimeout(() => resolve(null), ms)
  );
  const run = (async () => {
    const groq = await tryGroq(systemText, message);
    if (groq) return { reply: groq, modo: "ia-groq" as const };
    const deepseek = await tryDeepSeek(systemText, message);
    if (deepseek) return { reply: deepseek, modo: "ia-deepseek" as const };
    return null;
  })();
  return Promise.race([run, timeout]);
}

/** Igual que replyWithAI, con un tope TOTAL (10 s por defecto).
 *  El webhook corre en edge con límite de ~30 s y antes esperaba
 *  hasta 40 s seguidos (20 s por cerebro): si se pasaba, la
 *  función moría antes de mandar nada y el paciente no recibía
 *  respuesta (eso pasó el 2026-12-07 con "1" y "Ubicacion"). Con el
 *  tope, si la IA tarda, se cae a la respuesta local a tiempo. */
export async function replyWithAIBounded(
  orgName: string,
  message: string,
  ms = 10000
): Promise<{ reply: string; modo: Exclude<AiModo, "demo"> } | null> {
  const timeout = new Promise<null>((resolve) =>
    setTimeout(() => resolve(null), ms)
  );
  return Promise.race([replyWithAI(orgName, message), timeout]);
}
