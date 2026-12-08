// Prueba unitaria del menú del bot unificado (src/lib/unified-bot.ts).
// Sin runner de tests en el proyecto: se empaqueta con esbuild y se
// corre con node:
//   ./node_modules/.bin/esbuild scripts/test-unified-bot-menu.ts --bundle --platform=node --format=cjs --outfile=/tmp/test-unified-bot-menu.cjs && node /tmp/test-unified-bot-menu.cjs
// Casos: saludo, 1-4, intención de agendar, "sí/claro/va" solos,
// ubicación, horario, exclusión de preguntas sobre su propia cita,
// "gracias" y precios (6 servicios separados, sin juntar Limpieza
// Profilaxis con Resina chica). No toca red, citas ni Supabase.

import { demoReply, menuReply, WELCOME_PRICES } from "../src/lib/unified-bot";

const ORG = "Dentiplus Mexicali";

interface Case {
  name: string;
  run: () => boolean;
}

function linesOf(reply: string): string[] {
  return reply.split("\n").map((l) => l.trim());
}

function hasServiceLine(reply: string, name: string, price: string): boolean {
  return linesOf(reply).some(
    (l) => l.includes(name) && l.includes(price)
  );
}

function servicesSeparate(reply: string): boolean {
  // Cada servicio en su propio renglón: la línea de Limpieza
  // Profilaxis no menciona Resina, y viceversa.
  const lines = linesOf(reply);
  const prof = lines.find((l) => l.includes("Limpieza Profilaxis"));
  const resina = lines.find((l) => l.includes("Resina chica"));
  if (!prof || !resina) return false;
  if (prof.includes("Resina") || resina.includes("Limpieza")) return false;
  return true;
}

function pricesOk(reply: string): boolean {
  return (
    servicesSeparate(reply) &&
    hasServiceLine(reply, "Valoración", "$0") &&
    hasServiceLine(reply, "Limpieza Profilaxis", "$250") &&
    hasServiceLine(reply, "Limpieza Profunda", "$350") &&
    hasServiceLine(reply, "Resina chica", "$250") &&
    hasServiceLine(reply, "Reconstrucción de muela", "$400") &&
    hasServiceLine(reply, "Brackets metálicos", "$400") &&
    reply.includes(
      "También: endodoncia, blanqueamiento, implantes, extracciones, coronas y prótesis. Pregunta por tu precio."
    )
  );
}

const cases: Case[] = [
  {
    name: 'saludo "Hola" → menú 1-4, sin agendar',
    run: () => {
      const r = menuReply("Hola", ORG);
      return (
        !!r &&
        !r.wantsBooking &&
        r.reply.includes("1. Valoración gratis") &&
        r.reply.includes("2. Precios de bienvenida") &&
        r.reply.includes("3. Póliza Particular") &&
        r.reply.includes("4. Ubicación y horarios")
      );
    },
  },
  {
    name: '"1" → valoración, wantsBooking true',
    run: () => {
      const r = menuReply("1", ORG);
      return !!r && r.wantsBooking && r.reply.includes("valoración es sin costo");
    },
  },
  {
    name: '"2" → 6 servicios separados con precio correcto + línea También',
    run: () => {
      const r = menuReply("2", ORG);
      return !!r && !r.wantsBooking && pricesOk(r.reply);
    },
  },
  {
    name: '"3" → póliza, sin agendar',
    run: () => {
      const r = menuReply("3", ORG);
      return !!r && !r.wantsBooking && r.reply.includes("póliza particular");
    },
  },
  {
    name: '"4" → ubicación y horario, sin agendar',
    run: () => {
      const r = menuReply("4", ORG);
      return !!r && !r.wantsBooking && r.reply.includes("Plaza Pepys");
    },
  },
  {
    name: '"Agendar" → wantsBooking true (sin IA)',
    run: () => !!menuReply("Agendar", ORG)?.wantsBooking,
  },
  {
    name: '"agendar cita" → wantsBooking true (sin IA)',
    run: () => !!menuReply("agendar cita", ORG)?.wantsBooking,
  },
  {
    name: '"quiero cita" → wantsBooking true (sin IA)',
    run: () => !!menuReply("quiero cita", ORG)?.wantsBooking,
  },
  {
    name: '"reservar" → wantsBooking true (sin IA)',
    run: () => !!menuReply("reservar", ORG)?.wantsBooking,
  },
  {
    name: '"quiero agendar" → wantsBooking true (sin IA)',
    run: () => !!menuReply("quiero agendar", ORG)?.wantsBooking,
  },
  {
    name: '"sí" solo → wantsBooking true (sin IA)',
    run: () => !!menuReply("sí", ORG)?.wantsBooking,
  },
  {
    name: '"claro" solo → wantsBooking true (sin IA)',
    run: () => !!menuReply("claro", ORG)?.wantsBooking,
  },
  {
    name: '"va" solo → wantsBooking true (sin IA)',
    run: () => !!menuReply("va", ORG)?.wantsBooking,
  },
  {
    name: '"Ubicacion" → ubicación, sin agendar',
    run: () => {
      const r = menuReply("Ubicacion", ORG);
      return !!r && !r.wantsBooking && r.reply.includes("Plaza Pepys");
    },
  },
  {
    name: '"Horario" → horario, sin agendar',
    run: () => {
      const r = menuReply("Horario", ORG);
      // La rama de horario devuelve CLINIC_HOURS en minúsculas.
      return !!r && !r.wantsBooking && r.reply.toLowerCase().includes("lunes a sábado");
    },
  },
  {
    name: 'exclusión "mi cita" → null',
    run: () => menuReply("mi cita", ORG) === null,
  },
  {
    name: 'exclusión "donde es mi cita" → null',
    run: () => menuReply("donde es mi cita", ORG) === null,
  },
  {
    name: 'exclusión "cuando es mi cita" → null',
    run: () => menuReply("cuando es mi cita", ORG) === null,
  },
  {
    name: 'exclusión "que día es mi cita" → null',
    run: () => menuReply("que día es mi cita", ORG) === null,
  },
  {
    name: 'exclusión "tengo cita" → null',
    run: () => menuReply("tengo cita", ORG) === null,
  },
  {
    name: '"gracias" → demoReply "De nada", sin agendar',
    run: () => {
      const r = demoReply("gracias", ORG);
      return !r.wantsBooking && r.reply.includes("De nada");
    },
  },
  {
    name: '"cuánto cuesta la limpieza" → Profilaxis $250 y Resina chica $250 SEPARADOS, Profunda $350, Reconstrucción $400',
    run: () => {
      const r = demoReply("cuánto cuesta la limpieza", ORG);
      return !r.wantsBooking && pricesOk(r.reply);
    },
  },
  {
    name: "WELCOME_PRICES tiene los 6 servicios del flyer",
    run: () =>
      WELCOME_PRICES.length === 6 &&
      WELCOME_PRICES[0].name === "Valoración" &&
      WELCOME_PRICES[0].price === 0,
  },
];

let passed = 0;
for (const c of cases) {
  let ok = false;
  try {
    ok = c.run();
  } catch (e) {
    console.log(`FAIL: ${c.name} (excepción: ${e})`);
    continue;
  }
  console.log(`${ok ? "PASS" : "FAIL"}: ${c.name}`);
  if (ok) passed++;
}
console.log(`\n${passed}/${cases.length} casos pasaron.`);
process.exit(passed === cases.length ? 0 : 1);
