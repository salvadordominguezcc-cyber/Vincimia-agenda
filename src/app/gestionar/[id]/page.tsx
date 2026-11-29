// Página pública de gestión de una cita (cancelar / reagendar).
// /gestionar/[id]?t=[token] — el link vive en la descripción del
// evento de Google y en el panel. El token es HMAC del id con el
// secreto de la org (ver src/lib/manage-token.ts); sin token válido
// no se muestra nada de la cita.
// Cancelar tiene DOBLE confirmación en la UI (decisión de Salvador
// 2026-11-29): solo tras la segunda confirmación se cancela.
// Reagendar reutiliza los datos de la cita y solo pide fecha y hora
// nuevas, con huecos libres del servidor.

"use client";

// Cloudflare Pages (next-on-pages) exige runtime edge en las rutas dinámicas.
export const runtime = "edge";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { ClinicBookingHeader } from "@/components/BookingDesign";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { Organization } from "@/lib/types";
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  Clock,
  RotateCcw,
  XCircle,
} from "lucide-react";

interface ManageAppointment {
  id: string;
  patient: string;
  date: string;
  time: string;
  start_time: string;
  end_time: string;
  service: string;
  doctor: string | null;
  status: string;
  duration_minutes: number;
  price: number;
}

interface ManageOrg {
  name: string;
  address: string | null;
  hours_text: string | null;
}

interface Slot {
  hora_inicio: string;
  hora_fin: string;
  lugar: 1 | 2;
}

type View =
  | "loading"
  | "error"
  | "main"
  | "cancel-confirm"
  | "cancelled"
  | "reschedule"
  | "rescheduled";

function todayClinic(): string {
  return new Date().toLocaleDateString("en-CA", {
    timeZone: "America/Tijuana",
  });
}

export default function GestionarPage() {
  const params = useParams();
  const id = String((params as { id?: string }).id ?? "");
  const [token, setToken] = useState("");
  const [view, setView] = useState<View>("loading");
  const [error, setError] = useState("");
  const [appt, setAppt] = useState<ManageAppointment | null>(null);
  const [org, setOrg] = useState<ManageOrg | null>(null);

  // Reagendar
  const [date, setDate] = useState("");
  const [slots, setSlots] = useState<Slot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState("");
  const [picked, setPicked] = useState("");
  const [saving, setSaving] = useState(false);
  const [resultMsg, setResultMsg] = useState("");
  const [newDate, setNewDate] = useState("");
  const [newTime, setNewTime] = useState("");

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("t") ?? "";
    setToken(t);
    if (!id || !t) {
      setError("Este link no es válido.");
      setView("error");
      return;
    }
    fetch(`/api/appointments/manage?id=${encodeURIComponent(id)}&t=${encodeURIComponent(t)}`)
      .then((r) => r.json())
      .then((j) => {
        if (!j.ok) {
          setError(j.message ?? "Este link no es válido.");
          setView("error");
          return;
        }
        setAppt(j.appointment as ManageAppointment);
        setOrg(j.org as ManageOrg);
        setView("main");
      })
      .catch(() => {
        setError("No se pudo cargar la cita. Revisa tu conexión e inténtalo de nuevo.");
        setView("error");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const loadSlots = async (d: string) => {
    setDate(d);
    setPicked("");
    setSlots([]);
    setSlotsError("");
    if (!d) return;
    setSlotsLoading(true);
    try {
      const r = await fetch(
        `/api/appointments/manage?id=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}&slots=1&date=${encodeURIComponent(d)}`
      );
      const j = await r.json();
      if (!j.ok) {
        setSlotsError(j.message ?? "No se pudieron cargar los horarios.");
      } else {
        setSlots((j.slots ?? []) as Slot[]);
        if ((j.slots ?? []).length === 0) {
          setSlotsError("Ese día ya no hay horarios libres. Prueba otra fecha.");
        }
      }
    } catch {
      setSlotsError("No se pudieron cargar los horarios. Inténtalo de nuevo.");
    }
    setSlotsLoading(false);
  };

  const doCancel = async () => {
    setSaving(true);
    setResultMsg("");
    try {
      const r = await fetch("/api/appointments/cancel-public", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, t: token }),
      });
      const j = await r.json();
      if (!j.ok) {
        setResultMsg(j.message ?? "No se pudo cancelar la cita.");
      } else {
        setView("cancelled");
      }
    } catch {
      setResultMsg("No se pudo cancelar la cita. Revisa tu conexión e inténtalo de nuevo.");
    }
    setSaving(false);
  };

  const doReschedule = async () => {
    if (!date || !picked) return;
    setSaving(true);
    setResultMsg("");
    try {
      const r = await fetch("/api/appointments/reschedule-public", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, t: token, startISO: `${date}T${picked}:00` }),
      });
      const j = await r.json();
      if (!j.ok) {
        setResultMsg(j.message ?? "No se pudo reagendar la cita.");
      } else {
        const slot = slots.find((s) => s.hora_inicio === picked);
        setNewDate(date);
        setNewTime(slot ? `${slot.hora_inicio} – ${slot.hora_fin}` : picked);
        setView("rescheduled");
      }
    } catch {
      setResultMsg("No se pudo reagendar la cita. Revisa tu conexión e inténtalo de nuevo.");
    }
    setSaving(false);
  };

  const headerOrg: Organization = {
    id: "",
    name: org?.name ?? "Dentiplus Mexicali",
    slug: "",
    buffer_minutes: 30,
    address: org?.address ?? null,
    hours_text: org?.hours_text ?? null,
  } as Organization;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <main className="mx-auto max-w-2xl space-y-4 px-4 py-8">
        <ClinicBookingHeader org={headerOrg} compact />

        {view === "loading" && (
          <Card className="rounded-3xl border-2 border-[#e0f2fe]">
            <CardContent className="px-5 py-8 text-center text-slate-500">
              Cargando tu cita…
            </CardContent>
          </Card>
        )}

        {view === "error" && (
          <Card className="rounded-3xl border-2 border-red-200">
            <CardContent className="space-y-3 px-5 py-6 text-center">
              <XCircle className="mx-auto h-12 w-12 text-red-600" />
              <h1 className="text-xl font-bold text-[#1e1b4b]">
                No se pudo abrir esta cita
              </h1>
              <p className="text-sm text-slate-600">{error}</p>
              <p className="text-sm text-slate-500">
                Si te llegó este link por WhatsApp, pídele a la clínica que
                te mande uno nuevo.
              </p>
            </CardContent>
          </Card>
        )}

        {appt && (view === "main" || view === "cancel-confirm") && (
          <Card className="overflow-hidden rounded-3xl border-2 border-[#e0f2fe]">
            <CardContent className="space-y-4 px-5 py-5">
              <p className="flex items-center gap-2 text-xl font-extrabold text-[#1e1b4b]">
                <CalendarDays className="h-6 w-6 text-[#ec4899]" />
                {view === "cancel-confirm" ? "Cancelar cita" : "Gestionar tu cita"}
              </p>
              <div className="divide-y divide-slate-200">
                <div className="grid grid-cols-[110px_1fr] gap-2 py-2 text-left">
                  <span className="font-semibold text-slate-500">Paciente:</span>
                  <span className="font-semibold text-slate-900">{appt.patient}</span>
                </div>
                <div className="grid grid-cols-[110px_1fr] gap-2 py-2 text-left">
                  <span className="font-semibold text-slate-500">Fecha:</span>
                  <span className="font-semibold text-slate-900">{appt.date}</span>
                </div>
                <div className="grid grid-cols-[110px_1fr] gap-2 py-2 text-left">
                  <span className="font-semibold text-slate-500">Hora:</span>
                  <span className="font-semibold text-slate-900">{appt.time}</span>
                </div>
                <div className="grid grid-cols-[110px_1fr] gap-2 py-2 text-left">
                  <span className="font-semibold text-slate-500">Tratamiento:</span>
                  <span className="font-semibold text-slate-900">{appt.service}</span>
                </div>
                <div className="grid grid-cols-[110px_1fr] gap-2 py-2 text-left">
                  <span className="font-semibold text-slate-500">Doctor:</span>
                  <span className="font-semibold text-slate-900">
                    {appt.doctor ?? "Sin preferencia"}
                  </span>
                </div>
              </div>

              {appt.status === "cancelled" ? (
                <p className="rounded-lg bg-slate-100 p-3 text-sm font-medium text-slate-700">
                  Esta cita ya está cancelada.
                </p>
              ) : appt.status === "completed" ? (
                <p className="rounded-lg bg-slate-100 p-3 text-sm font-medium text-slate-700">
                  Esta cita ya se atendió.
                </p>
              ) : view === "cancel-confirm" ? (
                <>
                  <div className="flex items-start gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
                    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
                    <p>
                      <strong>¿Seguro que quieres cancelar esta cita?</strong>
                      <br />
                      Al cancelar se libera el espacio para otros pacientes.
                      No se puede deshacer desde aquí: si te arrepientes,
                      vuelve a agendar con la clínica.
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Button
                      type="button"
                      onClick={doCancel}
                      disabled={saving}
                      className="w-full bg-red-600 py-6 text-base font-bold text-white hover:bg-red-700"
                    >
                      {saving ? "Cancelando…" : "Sí, cancelar definitivamente"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setView("main")}
                      className="w-full py-6 text-base font-bold"
                    >
                      No, conservar cita
                    </Button>
                  </div>
                </>
              ) : (
                <div className="space-y-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setView("reschedule");
                      if (!date) loadSlots(todayClinic());
                    }}
                    className="w-full border-2 border-[#ec4899] py-6 text-base font-bold text-[#ec4899] hover:bg-pink-50"
                  >
                    <RotateCcw className="mr-2 h-5 w-5" />
                    Reagendar
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setView("cancel-confirm")}
                    className="w-full border-2 border-red-200 py-6 text-base font-bold text-red-700 hover:bg-red-50"
                  >
                    <XCircle className="mr-2 h-5 w-5" />
                    Cancelar cita
                  </Button>
                </div>
              )}
              {resultMsg && (
                <p className="rounded-lg bg-red-50 p-2 text-center text-sm font-medium text-red-800">
                  {resultMsg}
                </p>
              )}
            </CardContent>
          </Card>
        )}

        {appt && view === "reschedule" && (
          <Card className="overflow-hidden rounded-3xl border-2 border-[#e0f2fe]">
            <CardContent className="space-y-4 px-5 py-5">
              <p className="flex items-center gap-2 text-xl font-extrabold text-[#1e1b4b]">
                <RotateCcw className="h-6 w-6 text-[#ec4899]" />
                Reagendar cita
              </p>
              <p className="text-sm text-slate-600">
                {appt.patient} · {appt.service}
                {appt.doctor ? ` con ${appt.doctor}` : ""}. Elige la fecha y
                la hora nuevas; solo se muestran horarios libres.
              </p>
              <div>
                <label className="text-sm font-medium">Fecha nueva *</label>
                <input
                  type="date"
                  value={date}
                  min={todayClinic()}
                  onChange={(e) => loadSlots(e.target.value)}
                  className="mt-1 flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                />
              </div>
              <div>
                <label className="text-sm font-medium">Horarios libres *</label>
                {slotsLoading ? (
                  <p className="mt-2 text-sm text-slate-500">Buscando horarios…</p>
                ) : slots.length === 0 ? (
                  <p className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
                    {slotsError ||
                      "Elige una fecha para ver los horarios libres."}
                  </p>
                ) : (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {slots.map((s) => (
                      <button
                        key={s.hora_inicio}
                        type="button"
                        onClick={() => setPicked(s.hora_inicio)}
                        className={
                          picked === s.hora_inicio
                            ? "rounded-lg bg-[#ec4899] px-3 py-2 text-sm font-semibold text-white"
                            : "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-50"
                        }
                      >
                        {s.hora_inicio} – {s.hora_fin}
                        {s.lugar === 2 ? " · 2.º lugar" : ""}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {slotsError && slots.length > 0 && (
                <p className="text-sm text-amber-800">{slotsError}</p>
              )}
              <div className="space-y-2">
                <Button
                  type="button"
                  onClick={doReschedule}
                  disabled={saving || !date || !picked}
                  className="w-full bg-[#ec4899] py-6 text-base font-bold text-white hover:bg-[#db2777]"
                >
                  {saving ? "Reagendando…" : "Confirmar nuevo horario"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setView("main")}
                  className="w-full py-6 text-base font-bold"
                >
                  Volver
                </Button>
              </div>
              {resultMsg && (
                <p className="rounded-lg bg-red-50 p-2 text-center text-sm font-medium text-red-800">
                  {resultMsg}
                </p>
              )}
            </CardContent>
          </Card>
        )}

        {view === "cancelled" && (
          <Card className="rounded-3xl border-2 border-green-200">
            <CardContent className="space-y-3 px-5 py-6 text-center">
              <CheckCircle2 className="mx-auto h-12 w-12 text-green-600" />
              <h1 className="text-xl font-bold text-[#1e1b4b]">Cita cancelada</h1>
              <p className="text-sm text-slate-600">
                La cita quedó cancelada y el espacio quedó libre para otros
                pacientes.
              </p>
            </CardContent>
          </Card>
        )}

        {view === "rescheduled" && (
          <Card className="rounded-3xl border-2 border-green-200">
            <CardContent className="space-y-3 px-5 py-6 text-center">
              <CheckCircle2 className="mx-auto h-12 w-12 text-green-600" />
              <h1 className="text-xl font-bold text-[#1e1b4b]">
                Cita reagendada
              </h1>
              <p className="text-sm text-slate-600">
                Tu cita quedó para el {newDate} a las {newTime}.
              </p>
              <p className="flex items-start justify-center gap-2 text-sm text-slate-500">
                <Clock className="mt-0.5 h-4 w-4 shrink-0" />
                Te recomendamos llegar 15 minutos antes.
              </p>
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
}
