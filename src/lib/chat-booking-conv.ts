// Flujo conversacional de reserva dentro del DM (Instagram y
// TikTok): el bot pregunta tratamiento → día → hora → nombre →
// WhatsApp, todo con botones de respuesta rápida, y crea la cita
// pendiente. Sin formulario nativo: ni Instagram ni TikTok lo
// tienen. El estado vive en chat_booking_states (migración 013):
// si la tabla todavía no existe, el llamador cae al pase a WhatsApp
// de antes (no se rompe nada).
// Solo servidor. Lo usan el webhook de Instagram (vía
// meta-channels) y el de TikTok.

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CHAT_SERVICES,
  chatServiceByKey,
  createChatAppointment,
  freeSlotsForDay,
  getBookingState,
  saveBookingState,
  clearBookingState,
  proximosDias,
  buildRegistroMessage,
  fechaEnPalabras,
  horaEnPalabras,
  todayClinic,
  type BookingState,
} from "./server-chat-booking";
import { detectPhoneCountry, normalizePhone } from "./phone";

export interface ConvSender {
  sendText(text: string): Promise<void>;
  sendQuickReplies(
    text: string,
    replies: { title: string; payload: string }[]
  ): Promise<void>;
}

export interface ConvContext {
  supabase: SupabaseClient;
  orgId: string;
  orgSlug: string;
  orgName: string;
  channel: "instagram_dm" | "tiktok_dm";
  senderId: string;
  text: string;
  sender: ConvSender;
}

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();
}

/** ¿El texto es un payload de botón del flujo? BK|S:<servicio>,
 *  BK|D:<servicio>:<fecha>, BK|H:<servicio>:<fecha>:<hora>,
 *  BK|P:skip (sin WhatsApp), BK|X (cancelar). */
function parsePayload(text: string): string[] | null {
  if (!text.startsWith("BK|")) return null;
  return text.slice(3).split(":");
}

/** Títulos de respuesta rápida (máx. 20 caracteres en Meta). */
function serviceReplies(): { title: string; payload: string }[] {
  const titles: Record<string, string> = {
    valoracion: "Valoración GRATIS",
    limpieza_profilaxis: "Limpieza Profilaxis",
    limpieza_profunda: "Limpieza Profunda",
    resina_chica: "Resina chica $250",
    reconstruccion: "Reconstrucción $400",
    brackets: "Brackets $400/mes",
  };
  return CHAT_SERVICES.map((s) => ({
    title: titles[s.key] ?? s.label.slice(0, 20),
    payload: `BK|S:${s.key}`,
  }));
}

async function askService(ctx: ConvContext): Promise<void> {
  await ctx.sender.sendQuickReplies(
    `¿Qué tratamiento quieres? Estos son los precios de bienvenida:\n` +
      CHAT_SERVICES.map(
        (s) =>
          `• ${s.label === "Valoración · GRATIS" ? "Valoración GRATIS" : s.label}`
      ).join("\n"),
    serviceReplies()
  );
}

async function askDay(
  ctx: ConvContext,
  state: BookingState
): Promise<void> {
  const dias = proximosDias(7);
  await ctx.sender.sendQuickReplies(
    "¿Qué día te viene bien? La clínica abre de lunes a sábado, de 9:00 a. m. a 6:00 p. m.",
    dias.map((d) => ({
      title: d.etiqueta,
      payload: `BK|D:${state.servicio}:${d.fecha}`,
    }))
  );
}

async function askHour(
  ctx: ConvContext,
  state: BookingState
): Promise<boolean> {
  const slots = await freeSlotsForDay(ctx.supabase, state.fecha!, state.servicio!);
  if (!slots.ok || slots.huecos.length === 0) {
    await ctx.sender.sendText(
      slots.ok
        ? "Ese día ya no tiene horarios libres para ese tratamiento. Elige otro día."
        : slots.mensaje
    );
    await askDay(ctx, state);
    return false;
  }
  await ctx.sender.sendQuickReplies(
    `Estos horarios están libres el ${fechaEnPalabras(state.fecha!)}:`,
    slots.huecos.map((h) => ({
      title: horaEnPalabras(h.horaInicio),
      payload: `BK|H:${state.servicio}:${state.fecha}:${h.horaInicio}`,
    }))
  );
  return true;
}

async function askName(ctx: ConvContext): Promise<void> {
  await ctx.sender.sendText("Perfecto. ¿Cuál es tu nombre completo?");
}

async function askPhone(ctx: ConvContext): Promise<void> {
  await ctx.sender.sendQuickReplies(
    "¿Me pasas tu número de WhatsApp para confirmarte la cita? Solo lo usamos para eso.",
    [{ title: "Sin WhatsApp", payload: "BK|P:skip" }]
  );
}

/** ¿Ese texto es un tratamiento? Devuelve la clave o null. */
function matchService(text: string): string | null {
  const m = norm(text);
  if (/valoraci/.test(m)) return "valoracion";
  if (/profilaxis/.test(m)) return "limpieza_profilaxis";
  if (/profunda/.test(m)) return "limpieza_profunda";
  if (/resina/.test(m)) return "resina_chica";
  if (/reconstrucci/.test(m)) return "reconstruccion";
  if (/bracket|ortodoncia/.test(m)) return "brackets";
  if (/limpieza/.test(m)) return "limpieza_profilaxis";
  return null;
}

/** ¿Ese texto es un día? Devuelve la fecha ISO o null. */
function matchDay(text: string): string | null {
  const m = norm(text);
  const dias = proximosDias(7);
  if (m === "hoy") return todayClinic();
  if (m === "manana") {
    const d = new Date(`${todayClinic()}T12:00:00`);
    d.setDate(d.getDate() + 1);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return dias.some((x) => x.fecha === iso) ? iso : null;
  }
  const hit = dias.find((d) => norm(d.etiqueta) === m || d.fecha === m);
  return hit?.fecha ?? null;
}

/** Saca el teléfono de un texto libre. null = no trae número. */
function parsePhone(text: string): string | null {
  const digits = text.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10) return `52${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return digits;
  if (digits.length === 12 && digits.startsWith("52")) return digits;
  if (digits.length === 13 && digits.startsWith("521")) return `52${digits.slice(3)}`;
  return null;
}

function isCancel(text: string): boolean {
  return /^(cancelar|cancel|salir|no gracias|nel)$/.test(norm(text));
}

/** ¿El texto es una pregunta (precio, horario, ubicación...)? A
 *  medio flujo, una pregunta NO se traga como respuesta del paso:
 *  se devuelve handled:false para que conteste el cerebro y el
 *  flujo siga donde quedó. */
function isQuestion(text: string): boolean {
  const m = norm(text);
  return (
    m.includes("?") ||
    /^(que|cual|cuanto|cuando|donde|como|por que|tienen|manejan|atienden|abren|cierran|cuesta|sale|vale)\b/.test(m) ||
    /(precio|costo|cuesta|cuanto cuesta|donde (queda|estan|están)|a que hora abren|horario)/.test(m)
  );
}

async function finishBooking(
  ctx: ConvContext,
  state: BookingState,
  phone: string | null
): Promise<void> {
  const service = chatServiceByKey(state.servicio!);
  const res = await createChatAppointment(ctx.supabase, {
    orgSlug: ctx.orgSlug,
    source: ctx.channel,
    fullName: state.nombre!,
    phone,
    phoneCountry: phone ? detectPhoneCountry(phone) : undefined,
    serviceKey: state.servicio!,
    date: state.fecha!,
    time: state.hora!,
    idempotencyKey: `${ctx.channel}:${ctx.senderId}:${state.fecha}:${state.hora}:${state.servicio}`,
  });
  await clearBookingState(ctx.supabase, ctx.orgId, ctx.channel, ctx.senderId);
  if (res.ok) {
    await ctx.sender.sendText(
      buildRegistroMessage({
        servicio: service?.label ?? state.servicio!,
        fecha: res.fecha,
        horaInicio: res.horaInicio,
        conWhatsApp: Boolean(phone),
      })
    );
    return;
  }
  if (res.motivo === "ocupado") {
    await ctx.sender.sendText(
      "Ese horario se acaba de ocupar. Te muestro los horarios que quedan libres ese día:"
    );
    await askHour(ctx, state);
    // Se vuelve al paso de hora: se guarda el estado sin nombre.
    await saveBookingState(ctx.supabase, ctx.orgId, ctx.channel, ctx.senderId, {
      paso: "hora",
      servicio: state.servicio,
      fecha: state.fecha,
    });
    return;
  }
  await ctx.sender.sendText(
    `${res.mensaje} Si quieres, empezamos de nuevo escribiendo "agendar".`
  );
}

/**
 * Atiende un mensaje dentro del flujo conversacional de reserva.
 * Devuelve handled=true cuando el mensaje era parte del flujo (o
 * lo inicia). handled=false cuando no tiene que ver con agendar:
 * el llamador usa el cerebro normal.
 */
export async function handleConversationalBooking(
  ctx: ConvContext
): Promise<{ handled: boolean; tableMissing?: boolean }> {
  const { supabase } = ctx;
  const text = ctx.text.trim();
  const { state, tableMissing } = await getBookingState(
    supabase,
    ctx.orgId,
    ctx.channel,
    ctx.senderId
  );
  if (tableMissing) return { handled: false, tableMissing: true };
  if (isCancel(text)) {
    if (state) {
      await clearBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId);
      await ctx.sender.sendText(
        "Sin problema, cancelé la reserva. Cuando quieras agendar, escríbeme \"agendar\"."
      );
      return { handled: true };
    }
    return { handled: false };
  }

  const payload = parsePayload(text);
  if (payload) {
    const [kind, a, b, c] = payload;
    if (kind === "X") {
      await clearBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId);
      await ctx.sender.sendText("Sin problema, cancelé la reserva.");
      return { handled: true };
    }
    if (kind === "S" && chatServiceByKey(a ?? "")) {
      const next: BookingState = { paso: "dia", servicio: a };
      await saveBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId, next);
      await askDay(ctx, next);
      return { handled: true };
    }
    if (kind === "D" && chatServiceByKey(a ?? "") && b) {
      const next: BookingState = { paso: "hora", servicio: a, fecha: b };
      await saveBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId, next);
      const ok = await askHour(ctx, next);
      if (!ok) {
        await saveBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId, {
          paso: "dia",
          servicio: a,
        });
      }
      return { handled: true };
    }
    if (kind === "H" && chatServiceByKey(a ?? "") && b && c) {
      const next: BookingState = { paso: "nombre", servicio: a, fecha: b, hora: c };
      await saveBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId, next);
      await askName(ctx);
      return { handled: true };
    }
    if (kind === "P" && a === "skip" && state?.paso === "telefono") {
      await finishBooking(ctx, state, null);
      return { handled: true };
    }
    return { handled: true };
  }

  if (!state) return { handled: false };

  // El paciente contesta con texto libre según el paso en el que va.
  if (state.paso === "servicio") {
    const key = matchService(text);
    if (!key) {
      if (isQuestion(text)) return { handled: false };
      await askService(ctx);
      return { handled: true };
    }
    const next: BookingState = { paso: "dia", servicio: key };
    await saveBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId, next);
    await askDay(ctx, next);
    return { handled: true };
  }
  if (state.paso === "dia") {
    const fecha = matchDay(text);
    if (!fecha) {
      if (isQuestion(text)) return { handled: false };
      await askDay(ctx, state);
      return { handled: true };
    }
    const next: BookingState = { paso: "hora", servicio: state.servicio, fecha };
    await saveBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId, next);
    const ok = await askHour(ctx, next);
    if (!ok) {
      await saveBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId, {
        paso: "dia",
        servicio: state.servicio,
      });
    }
    return { handled: true };
  }
  if (state.paso === "hora") {
    const m = /^([01]\d|2[0-3]):([0-5]\d)/.exec(text);
    if (!m) {
      if (isQuestion(text)) return { handled: false };
      await askHour(ctx, state);
      return { handled: true };
    }
    const hora = `${m[1]}:${m[2]}`;
    const slots = await freeSlotsForDay(supabase, state.fecha!, state.servicio!);
    const libre =
      slots.ok && slots.huecos.some((h) => h.horaInicio === hora);
    if (!libre) {
      await ctx.sender.sendText("Ese horario ya no está libre. Elige uno de estos:");
      await askHour(ctx, state);
      return { handled: true };
    }
    const next: BookingState = {
      paso: "nombre",
      servicio: state.servicio,
      fecha: state.fecha,
      hora,
    };
    await saveBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId, next);
    await askName(ctx);
    return { handled: true };
  }
  if (state.paso === "nombre") {
    if (isQuestion(text)) {
      // Preguntó otra cosa: se sale del flujo y contesta el cerebro.
      await clearBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId);
      return { handled: false };
    }
    const nombre = text.replace(/\s+/g, " ").trim();
    if (nombre.length < 3 || /\d{7,}/.test(nombre)) {
      await ctx.sender.sendText("No te entendí el nombre. Escríbeme tu nombre completo, por favor.");
      return { handled: true };
    }
    const next: BookingState = { ...state, paso: "telefono", nombre };
    await saveBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId, next);
    await askPhone(ctx);
    return { handled: true };
  }
  if (state.paso === "telefono") {
    if (isQuestion(text)) {
      await clearBookingState(supabase, ctx.orgId, ctx.channel, ctx.senderId);
      return { handled: false };
    }
    if (/sin whatsapp|no tengo|omitir|no quiero/.test(norm(text))) {
      await finishBooking(ctx, state, null);
      return { handled: true };
    }
    const phone = parsePhone(text);
    if (!phone) {
      await ctx.sender.sendText(
        "Ese número no me quedó claro. Escríbelo con 10 dígitos (por ejemplo 663 123 4567) o toca \"Sin WhatsApp\"."
      );
      await ctx.sender.sendQuickReplies("¿Me pasas tu WhatsApp?", [
        { title: "Sin WhatsApp", payload: "BK|P:skip" },
      ]);
      return { handled: true };
    }
    const normalized = normalizePhone(phone, detectPhoneCountry(phone));
    await finishBooking(ctx, state, normalized);
    return { handled: true };
  }
  return { handled: false };
}

/** Inicia el flujo conversacional (el paciente quiere agendar). */
export async function startConversationalBooking(
  ctx: ConvContext
): Promise<{ started: boolean; tableMissing?: boolean }> {
  const { state, tableMissing } = await getBookingState(
    ctx.supabase,
    ctx.orgId,
    ctx.channel,
    ctx.senderId
  );
  if (tableMissing) return { started: false, tableMissing: true };
  if (state) {
    // Ya iba a medio camino: se retoma donde quedó.
    const resumed = await handleConversationalBooking({ ...ctx, text: "" });
    if (resumed.handled) return { started: true };
  }
  const ok = await saveBookingState(ctx.supabase, ctx.orgId, ctx.channel, ctx.senderId, {
    paso: "servicio",
  });
  if (!ok) return { started: false, tableMissing: true };
  await askService(ctx);
  return { started: true };
}
