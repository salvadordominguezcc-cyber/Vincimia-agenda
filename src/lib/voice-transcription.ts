// Transcripción de notas de voz entrantes — SOLO SERVIDOR.
// Decisión de Salvador (2026-12-11): cuando el cliente manda una
// nota de voz, se transcribe con Groq Whisper usando la misma
// GROQ_API_KEY que ya vive en Cloudflare (sin llaves nuevas) y la
// transcripción entra al cerebro como si el cliente la hubiera
// escrito. Si la transcripción falla, el llamador pide que lo
// escriba por texto: nunca se queda callado.

const GROQ_TRANSCRIPTIONS_URL =
  "https://api.groq.com/openai/v1/audio/transcriptions";
const WHISPER_MODEL = "whisper-large-v3-turbo";

/** Extensión de archivo según el tipo de audio que manda Meta
 *  (Messenger: mp4/aac; WhatsApp: ogg/opus). Whisper decide el
 *  formato por la extensión del nombre, así que importa. */
function extensionFor(contentType?: string | null): string {
  const ct = (contentType ?? "").toLowerCase();
  if (ct.includes("ogg")) return "ogg";
  if (ct.includes("mpeg") || ct.includes("mp3")) return "mp3";
  if (ct.includes("mp4") || ct.includes("m4a") || ct.includes("aac"))
    return "m4a";
  if (ct.includes("wav")) return "wav";
  if (ct.includes("webm")) return "webm";
  if (ct.includes("amr")) return "amr";
  return "ogg";
}

export interface TranscriptionResult {
  text: string | null;
  /** Error corto (estado HTTP, "tiempo agotado", "sin clave"…):
   *  nunca llaves ni cuerpos de respuesta. */
  error: string | null;
}

/**
 * Transcribe los bytes de una nota de voz con Groq Whisper, en
 * español. Nunca lanza: sin GROQ_API_KEY o si Groq falla devuelve
 * text null con el error corto.
 */
export async function transcribeVoiceNote(
  bytes: Uint8Array,
  contentType?: string | null
): Promise<TranscriptionResult> {
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key) return { text: null, error: "sin clave" };
  if (bytes.length === 0) return { text: null, error: "audio vacío" };
  try {
    const form = new FormData();
    form.append(
      "file",
      new Blob([bytes as BlobPart], {
        type: contentType || "audio/ogg",
      }),
      `nota-de-voz.${extensionFor(contentType)}`
    );
    form.append("model", WHISPER_MODEL);
    form.append("language", "es");
    form.append("response_format", "json");
    // Tope de 9 s: el camino completo de la nota de voz
    // (descarga 6 s + Whisper + Supabase + envío 6 s) tiene que
    // caber en el límite de la función edge (~30 s) con margen
    // para mandar el respaldo si algo falla. Con 20 s la función
    // moría antes de contestar (2026-12-11).
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    let res: Response;
    try {
      res = await fetch(GROQ_TRANSCRIPTIONS_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}` },
        body: form,
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return { text: null, error: `HTTP ${res.status}` };
    const json = (await res.json()) as { text?: string };
    const text = json.text?.trim() || null;
    return text
      ? { text, error: null }
      : { text: null, error: "sin respuesta" };
  } catch (e) {
    return {
      text: null,
      error:
        (e as Error)?.name === "AbortError" ? "tiempo agotado" : "error de red",
    };
  }
}
