// Endpoint de intercambio de datos del WhatsApp Flow
// (reserva de cita Dentiplus). Meta lo llama cuando el paciente
// abre el Flow y cuando pide los horarios de un día.
// POST /api/whatsapp/flow
//
// Contrato de Meta (Flows con data_api_version 3.0):
// - La petición viene CIFRADA: encrypted_aes_key (RSA-OAEP
//   SHA-256 con la llave pública subida a Meta), encrypted_flow_data
//   (AES-128-GCM) e initial_vector, todo en base64. La llave privada
//   vive en Cloudflare como WHATSAPP_FLOW_PRIVATE_KEY (PEM PKCS#8).
//   La respuesta se cifra con la misma llave AES y el IV invertido
//   (XOR 0xFF por byte), y se devuelve como texto base64 crudo.
// - Sin cifrado (solo para probar con curl): si el cuerpo trae
//   `action` directamente, se contesta en JSON plano.
// - Acciones: ping → {status:"active"}; INIT → primera pantalla;
//   data_exchange → valida la fecha y devuelve los horarios libres
//   (HORAS) o SIN_HORARIOS; BACK → pantalla anterior.
// - La creación de la cita NO pasa por aquí: llega al webhook como
//   nfm_reply cuando el paciente confirma (la acción `complete` no
//   llama a este endpoint). Este endpoint solo valida y consulta.

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import {
  chatServiceByKey,
  freeSlotsForDay,
  todayClinic,
  weekdayOf,
} from "@/lib/server-chat-booking";

const FLOW_VERSION = "3.0";

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function pemToDer(pem: string): Uint8Array {
  const clean = pem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  return b64ToBytes(clean);
}

async function decryptRequest(body: {
  encrypted_aes_key: string;
  encrypted_flow_data: string;
  initial_vector: string;
}): Promise<{ payload: Record<string, unknown>; aesKey: CryptoKey; iv: Uint8Array }> {
  const privatePem = process.env.WHATSAPP_FLOW_PRIVATE_KEY?.trim();
  if (!privatePem) {
    throw new Error("Falta WHATSAPP_FLOW_PRIVATE_KEY en el servidor.");
  }
  const subtle = globalThis.crypto.subtle;
  const privateKey = await subtle.importKey(
    "pkcs8",
    pemToDer(privatePem) as BufferSource,
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["decrypt"]
  );
  const aesKeyBytes = new Uint8Array(
    await subtle.decrypt(
      { name: "RSA-OAEP" },
      privateKey,
      b64ToBytes(body.encrypted_aes_key) as BufferSource
    )
  );
  const aesKey = await subtle.importKey(
    "raw",
    aesKeyBytes as BufferSource,
    { name: "AES-GCM", length: 128 },
    false,
    ["decrypt", "encrypt"]
  );
  const iv = b64ToBytes(body.initial_vector);
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    aesKey,
    b64ToBytes(body.encrypted_flow_data) as BufferSource
  );
  const payload = JSON.parse(new TextDecoder().decode(plain)) as Record<
    string,
    unknown
  >;
  return { payload, aesKey, iv };
}

async function encryptResponse(
  response: Record<string, unknown>,
  aesKey: CryptoKey,
  iv: Uint8Array
): Promise<string> {
  const flipped = new Uint8Array(iv.length);
  for (let i = 0; i < iv.length; i++) flipped[i] = iv[i] ^ 0xff;
  const cipher = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: flipped as BufferSource },
    aesKey,
    new TextEncoder().encode(JSON.stringify(response))
  );
  return bytesToB64(new Uint8Array(cipher));
}

interface FlowData {
  accion?: string;
  fecha?: string;
  tratamiento?: string;
  nombre?: string;
  error?: string;
}

async function handleAction(
  action: string,
  screen: string,
  data: FlowData
): Promise<{ screen?: string; data: Record<string, unknown> }> {
  if (action === "ping") {
    return { data: { status: "active" } };
  }
  if (action === "INIT") {
    return { screen: "DATOS", data: {} };
  }
  if (action === "BACK") {
    if (screen === "HORAS" || screen === "SIN_HORARIOS") {
      return { screen: "HORARIO", data: {} };
    }
    return { screen: "DATOS", data: {} };
  }
  if (action === "data_exchange") {
    // El paciente eligió fecha y pidió los horarios libres.
    const fecha = String(data.fecha ?? "").trim();
    const servicio = chatServiceByKey(String(data.tratamiento ?? "").trim());
    if (!servicio) {
      return { screen: "DATOS", data: {} };
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      return { screen: "HORARIO", data: { error: "Elige una fecha para tu cita." } };
    }
    if (fecha < todayClinic()) {
      return { screen: "HORARIO", data: { error: "Esa fecha ya pasó. Elige otro día." } };
    }
    if (weekdayOf(fecha) === 0) {
      return {
        screen: "HORARIO",
        data: { error: "El domingo la clínica está cerrada. Elige un día entre lunes y sábado." },
      };
    }
    const supabase = supabaseServer();
    if (!supabase) {
      return { screen: "HORARIO", data: { error: "No pude revisar los horarios ahorita. Inténtalo de nuevo." } };
    }
    const slots = await freeSlotsForDay(supabase, fecha, servicio.key);
    if (!slots.ok || slots.huecos.length === 0) {
      return { screen: "SIN_HORARIOS", data: {} };
    }
    return {
      screen: "HORAS",
      data: {
        horas: slots.huecos.map((h) => {
          const hr = Number(h.horaInicio.slice(0, 2));
          const h12 = hr % 12 === 0 ? 12 : hr % 12;
          const sufijo = hr < 12 ? "a. m." : "p. m.";
          return {
            id: h.horaInicio,
            title: `${h12}:${h.horaInicio.slice(3, 5)} ${sufijo}`,
          };
        }),
      },
    };
  }
  return { data: { status: "active" } };
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, message: "JSON inválido." }, { status: 400 });
  }
  const encrypted =
    typeof body.encrypted_aes_key === "string" &&
    typeof body.encrypted_flow_data === "string" &&
    typeof body.initial_vector === "string";
  try {
    if (encrypted) {
      const { payload, aesKey, iv } = await decryptRequest(
        body as {
          encrypted_aes_key: string;
          encrypted_flow_data: string;
          initial_vector: string;
        }
      );
      const action = String(payload.action ?? "");
      const screen = String(payload.screen ?? "");
      const data = (payload.data ?? {}) as FlowData;
      const out = await handleAction(action, screen, data);
      const response = { version: FLOW_VERSION, ...out };
      const cipher = await encryptResponse(response, aesKey, iv);
      return new Response(cipher, {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      });
    }
    // Modo plano (solo para probar con curl): el cuerpo ya trae
    // action/screen/data sin cifrar.
    const action = String(body.action ?? "");
    const screen = String(body.screen ?? "");
    const data = (body.data ?? {}) as FlowData;
    const out = await handleAction(action, screen, data);
    return Response.json({ version: FLOW_VERSION, ...out });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Error en el Flow.";
    // Con cifrado, un error se contesta en plano: Meta lo registra y
    // el paciente ve el error en el chat, no se queda colgado.
    return Response.json({ ok: false, message }, { status: 500 });
  }
}
