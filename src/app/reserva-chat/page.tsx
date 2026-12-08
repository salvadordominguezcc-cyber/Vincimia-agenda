// Formulario de reserva que se abre DENTRO de Messenger (webview).
// Lo manda el bot con un botón "Agendar cita" y se llena sin salir
// de Messenger. Al enviar, crea la cita pendiente por
// /api/chat-booking/create y muestra la confirmación de registro
// (la clínica confirma después por WhatsApp; nada de esto crea
// evento de Google ni manda confirmación).
// Es una página pública, sin login: los datos del paciente viajan
// solo en el POST. Los servicios y precios son los de bienvenida
// (fuente de verdad: src/lib/server-chat-booking.ts).

"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

const SERVICIOS = [
  { key: "valoracion", label: "Valoración · GRATIS", price: 0 },
  { key: "limpieza_profilaxis", label: "Limpieza Profilaxis · $250", price: 250 },
  { key: "limpieza_profunda", label: "Limpieza Profunda · $350", price: 350 },
  { key: "resina_chica", label: "Resina chica · $250", price: 250 },
  { key: "reconstruccion", label: "Reconstrucción de muela · $400", price: 400 },
  { key: "brackets", label: "Brackets metálicos · $400/mes", price: 400 },
];

interface Hueco {
  hora_inicio: string;
  hora_fin: string;
  lugar: 1 | 2;
}

function horaBonita(hhmm: string): string {
  const h = Number(hhmm.slice(0, 2));
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${hhmm.slice(3, 5)} ${h < 12 ? "a. m." : "p. m."}`;
}

function fechaBonita(fecha: string): string {
  const dias = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  const meses = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  const d = new Date(`${fecha}T12:00:00`);
  return `${dias[d.getDay()]} ${d.getDate()} de ${meses[d.getMonth()]}`;
}

function hoyISO(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function Formulario() {
  const params = useSearchParams();
  const slug = params.get("org") ?? "clinica-dentiplus";
  const canal = params.get("canal") ?? "messenger";
  const senderId = params.get("sender") ?? "";

  const [nombre, setNombre] = useState("");
  const [telefono, setTelefono] = useState("");
  const [servicio, setServicio] = useState("valoracion");
  const [fecha, setFecha] = useState("");
  const [hora, setHora] = useState("");
  const [huecos, setHuecos] = useState<Hueco[]>([]);
  const [cargandoHoras, setCargandoHoras] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState("");
  const [listo, setListo] = useState<{
    servicio: string;
    fecha: string;
    hora: string;
  } | null>(null);

  useEffect(() => {
    setHora("");
    setHuecos([]);
    if (!fecha || !servicio) return;
    setCargandoHoras(true);
    fetch(
      `/api/chat-booking/slots?slug=${encodeURIComponent(slug)}&servicio=${encodeURIComponent(servicio)}&fecha=${encodeURIComponent(fecha)}`
    )
      .then((r) => r.json())
      .then((j) => {
        if (j.ok) setHuecos(j.huecos as Hueco[]);
        else setError(j.message ?? "No se pudieron cargar los horarios.");
      })
      .catch(() => setError("No se pudieron cargar los horarios. Inténtalo de nuevo."))
      .finally(() => setCargandoHoras(false));
  }, [fecha, servicio, slug]);

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!nombre.trim() || !fecha || !hora) {
      setError("Faltan el nombre, la fecha o la hora.");
      return;
    }
    setEnviando(true);
    try {
      const res = await fetch("/api/chat-booking/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug,
          canal,
          sender_id: senderId || undefined,
          nombre: nombre.trim(),
          telefono: telefono.trim() || undefined,
          servicio,
          fecha,
          hora,
        }),
      });
      const j = await res.json();
      if (!j.ok) {
        setError(j.message ?? "No se pudo registrar la cita.");
        return;
      }
      setListo({ servicio: j.servicio as string, fecha: j.fecha as string, hora: j.hora as string });
    } catch {
      setError("No se pudo registrar la cita. Inténtalo de nuevo.");
    } finally {
      setEnviando(false);
    }
  }

  if (listo) {
    return (
      <main style={styles.main}>
        <div style={styles.card}>
          <h1 style={styles.title}>¡Listo! Tu solicitud quedó registrada</h1>
          <p style={styles.text}>
            {listo.servicio}
            <br />
            {fechaBonita(listo.fecha)} a las {horaBonita(listo.hora)}
          </p>
          <p style={styles.text}>
            La clínica te confirma por WhatsApp. Te esperamos en Plaza
            Pepys, segundo piso, local 5.
          </p>
          <p style={styles.small}>Puedes cerrar esta ventana.</p>
        </div>
      </main>
    );
  }

  return (
    <main style={styles.main}>
      <div style={styles.card}>
        <h1 style={styles.title}>Agendar cita</h1>
        <p style={styles.text}>
          Dentiplus Mexicali · Plaza Pepys, segundo piso, local 5.
          Lunes a sábado, 9:00 a. m. a 6:00 p. m.
        </p>
        <form onSubmit={enviar} style={styles.form}>
          <label style={styles.label}>
            Nombre completo
            <input
              style={styles.input}
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              placeholder="Tu nombre"
              required
              minLength={3}
            />
          </label>
          <label style={styles.label}>
            Tratamiento
            <select
              style={styles.input}
              value={servicio}
              onChange={(e) => setServicio(e.target.value)}
            >
              {SERVICIOS.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label style={styles.label}>
            Fecha
            <input
              style={styles.input}
              type="date"
              value={fecha}
              min={hoyISO()}
              onChange={(e) => setFecha(e.target.value)}
              required
            />
          </label>
          <label style={styles.label}>
            Hora
            <select
              style={styles.input}
              value={hora}
              onChange={(e) => setHora(e.target.value)}
              required
              disabled={!fecha || cargandoHoras || huecos.length === 0}
            >
              <option value="">
                {cargandoHoras
                  ? "Buscando horarios…"
                  : !fecha
                    ? "Primero elige la fecha"
                    : huecos.length === 0
                      ? "Sin horarios libres ese día"
                      : "Elige la hora"}
              </option>
              {huecos.map((h) => (
                <option key={h.hora_inicio} value={h.hora_inicio}>
                  {horaBonita(h.hora_inicio)}
                </option>
              ))}
            </select>
          </label>
          <label style={styles.label}>
            WhatsApp para confirmarte (opcional)
            <input
              style={styles.input}
              value={telefono}
              onChange={(e) => setTelefono(e.target.value)}
              placeholder="663 123 4567"
              inputMode="tel"
            />
          </label>
          {error && <p style={styles.error}>{error}</p>}
          <button type="submit" style={styles.button} disabled={enviando}>
            {enviando ? "Registrando…" : "Confirmar cita"}
          </button>
          <p style={styles.small}>
            Tu solicitud queda registrada como pendiente; la clínica te
            confirma por WhatsApp.
          </p>
        </form>
      </div>
    </main>
  );
}

export default function ReservaChatPage() {
  return (
    <Suspense>
      <Formulario />
    </Suspense>
  );
}

const styles: Record<string, React.CSSProperties> = {
  main: {
    minHeight: "100vh",
    background: "#f6fbfc",
    display: "flex",
    justifyContent: "center",
    padding: "24px 12px",
    fontFamily: "system-ui, sans-serif",
  },
  card: {
    width: "100%",
    maxWidth: 480,
    background: "#fff",
    borderRadius: 16,
    padding: 24,
    boxShadow: "0 2px 16px rgba(0,0,0,0.08)",
    height: "fit-content",
  },
  title: { fontSize: 22, margin: "0 0 8px", color: "#0f2a3d" },
  text: { fontSize: 15, color: "#334155", lineHeight: 1.5, margin: "0 0 16px" },
  form: { display: "flex", flexDirection: "column", gap: 14 },
  label: { fontSize: 14, fontWeight: 600, color: "#0f2a3d", display: "flex", flexDirection: "column", gap: 6 },
  input: {
    fontSize: 16,
    padding: "10px 12px",
    borderRadius: 10,
    border: "1px solid #cbd5e1",
    width: "100%",
    boxSizing: "border-box",
  },
  button: {
    fontSize: 17,
    fontWeight: 700,
    padding: "12px",
    borderRadius: 12,
    border: "none",
    background: "#0ea5a5",
    color: "#fff",
    cursor: "pointer",
  },
  error: { color: "#b91c1c", fontSize: 14, margin: 0 },
  small: { fontSize: 13, color: "#64748b", lineHeight: 1.4, margin: "4px 0 0" },
};
