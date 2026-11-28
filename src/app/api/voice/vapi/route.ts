// Webhook único de Vapi para el agente de voz — Vincimia Agenda.
// POST /api/voice/vapi
// Vapi manda aquí las function calls (consultar_huecos, agendar_cita)
// y el end-of-call-report. Autenticación: firma HMAC-SHA256 del cuerpo
// crudo en el header x-vapi-signature, con el secreto VAPI_SERVER_SECRET
// (variable en Cloudflare; mismo valor en el serverUrlSecret del
// asistente en Vapi). Sin firma válida → 401 y no se ejecuta nada.
// Si el secreto no está configurado en el servidor, todo da 401:
// hay que ponerlo en Cloudflare antes de conectar el asistente.
//
// Nunca responde 500 a una herramienta: un error se devuelve como
// resultado { ok:false, mensaje } para que el agente lo diga y lo
// reintente con el paciente (un 500 hace que Vapi marque la
// herramienta como fallida). Nunca manda WhatsApp ni promete
// confirmación por WhatsApp (decisión vigente 2026-11-28: Vincimia
// no manda mensajes a clientes reales por ahora; Confirmafy es el
// único que confirma). Las citas nacen pendientes.

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import {
  agendarCita,
  consultarHuecos,
  type AgendarResult,
  type ConsultarResult,
} from "@/lib/server-voice";

const PREFS = ["manana", "tarde", "cualquiera"] as const;
type Preferencia = (typeof PREFS)[number];

/** Compara dos cadenas en tiempo constante (sin timingSafeEqual en
 *  el runtime edge). */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** Verifica x-vapi-signature: HMAC-SHA256 hex del cuerpo crudo con
 *  VAPI_SERVER_SECRET. Acepta también el digest en base64, por si
 *  Vapi lo manda así. Sin secreto configurado, nada pasa. */
async function verifyVapiSignature(
  rawBody: string,
  signature: string | null
): Promise<boolean> {
  const secret = process.env.VAPI_SERVER_SECRET;
  if (!secret || !signature) return false;
  const sig = signature.trim().toLowerCase().replace(/^sha256=/, "");
  if (!sig) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode(rawBody))
  );
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (constantTimeEqual(hex, sig)) return true;
  // Base64 del mismo digest, por tolerancia al formato.
  let b64 = "";
  const chunk = 0x8000;
  for (let i = 0; i < mac.length; i += chunk) {
    b64 += String.fromCharCode(...mac.subarray(i, i + chunk));
  }
  return constantTimeEqual(btoa(b64), sig);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // No es JSON: se trata como vacío.
    }
  }
  return {};
}

function str(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function preferenciaOf(value: unknown): Preferencia {
  const v = str(value).trim().toLowerCase();
  return (PREFS as readonly string[]).includes(v)
    ? (v as Preferencia)
    : "cualquiera";
}

export async function POST(req: Request) {
  const signature = req.headers.get("x-vapi-signature");
  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return Response.json({ error: "firma inválida" }, { status: 401 });
  }
  if (!(await verifyVapiSignature(rawBody, signature))) {
    return Response.json({ error: "firma inválida" }, { status: 401 });
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "JSON inválido." }, { status: 400 });
  }
  const message = asRecord(body.message);
  const type = str(message.type);
  const call = asRecord(message.call);
  const customer = asRecord(call.customer);
  const callId = str(call.id) || null;
  const callerPhone = str(customer.number) || null;

  // --- Function calls: un resultado por toolCallId, en el mismo orden.
  if (type === "tool-calls") {
    const toolCallList = Array.isArray(message.toolCallList)
      ? (message.toolCallList as unknown[])
      : [];
    const supabase = supabaseServer();
    const results: {
      name: string;
      toolCallId: string;
      result: string;
    }[] = [];
    for (const item of toolCallList) {
      const tool = asRecord(item);
      const fn = asRecord(tool.function);
      const name = str(fn.name);
      const toolCallId = str(tool.id);
      const args = asRecord(fn.arguments);
      let result: ConsultarResult | AgendarResult | { ok: false; mensaje: string };
      try {
        if (!supabase) {
          result = {
            ok: false,
            mensaje:
              name === "agendar_cita"
                ? "No pude registrarla ahorita. ¿Me permite intentarlo de nuevo?"
                : "No pude revisar los horarios ahorita. ¿Me dice otro día para intentarlo?",
          };
        } else if (name === "consultar_huecos") {
          result = await consultarHuecos(
            supabase,
            str(args.fecha),
            str(args.servicio),
            preferenciaOf(args.preferencia)
          );
        } else if (name === "agendar_cita") {
          result = await agendarCita(supabase, {
            nombre: str(args.nombre),
            telefono: str(args.telefono),
            fecha: str(args.fecha),
            hora_inicio: str(args.hora_inicio),
            servicio: str(args.servicio),
            tiene_whatsapp: args.tiene_whatsapp !== false,
            vapiCallId: callId,
            callerPhone,
          });
        } else {
          result = { ok: false, mensaje: "herramienta desconocida" };
        }
      } catch (e) {
        // Nunca 500: el agente debe poder decirle al paciente que lo
        // intente de nuevo, no escuchar un error de herramienta.
        console.error("[voice/vapi] error en herramienta", name, e);
        result = {
          ok: false,
          mensaje:
            name === "agendar_cita"
              ? "No pude registrarla ahorita. ¿Me permite intentarlo de nuevo?"
              : "No pude revisar los horarios ahorita. ¿Me dice otro día para intentarlo?",
        };
      }
      results.push({
        name,
        toolCallId,
        result: JSON.stringify(result),
      });
    }
    return Response.json({ results });
  }

  // --- Fin de la llamada: registro en el log del servidor (fase 1;
  // la tabla voice_calls en Supabase es fase 2, ver PLAN-VAPI.md §11).
  if (type === "end-of-call-report") {
    const transcript = str(message.transcript);
    const summary = str(message.summary);
    console.log(
      JSON.stringify({
        voice_call: {
          provider: "vapi",
          call_id: callId,
          ended_reason: str(message.endedReason) || null,
          duration_seconds:
            typeof message.durationSeconds === "number"
              ? message.durationSeconds
              : null,
          customer_number: callerPhone,
          transcript: transcript ? transcript.slice(0, 2000) : null,
          summary: summary ? summary.slice(0, 1000) : null,
        },
      })
    );
    return Response.json({});
  }

  // Cualquier otro tipo (status-update, transcript, etc.): 200 sin
  // hacer nada, para que Vapi no reintente.
  return Response.json({});
}
