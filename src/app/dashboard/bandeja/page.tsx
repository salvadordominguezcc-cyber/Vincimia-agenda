// Bandeja de equipo — estilo "Sonrisa Dental" (mockup aprobado
// 2026-12-08): tres columnas — Inbox, conversación y detalles del
// contacto con su cita. WhatsApp, Messenger, Instagram y TikTok en
// un solo lugar, pero SOLO WhatsApp está en vivo para Dentiplus:
// Messenger, Instagram y TikTok se muestran como "Pendiente de
// conectar" y nunca se fingen datos de esos canales.
// Las conversaciones REALES llegan de la nube (GET /api/inbox/list,
// tablas de la migración 014). Si la nube todavía no existe (falta
// aplicar la 014 en Supabase), el panel lo dice claro y muestra las
// conversaciones de ejemplo de este aparato, marcadas como "Ejemplo".
// Funciones CRM: etiquetas, notas internas, resumen con IA,
// sugerencia de respuesta con IA, respuestas rápidas y acciones de
// cita (Agendar / Confirmar / Reagendar) dentro del panel. Se
// mantienen filtros, asignación, resuelto/reabrir, envío, borradores
// y reinicio. Confirmar respeta el interruptor de confirmaciones
// (apagado: solo confirma en Vincimia, sin Google ni WhatsApp).
"use client";

import { useEffect, useState } from "react";
import {
  exampleConversations,
  type AssigneeRole,
  type Conversation,
  type ConversationStatus,
  type InboxChannel,
} from "@/lib/inbox";
import { sendWindowNote } from "@/lib/messages";
import { loadStore } from "@/lib/store";
import { Button } from "@/components/ui/button";

const KEY = "vincimia-bandeja-v1";
const ORG_ID = "11111111-1111-1111-1111-111111111111";

type UiChannel = InboxChannel | "tiktok";
type FilterTab = "todas" | "no_leidas" | "requieren_asesor";

interface UiMessage {
  id: string;
  from: "paciente" | "equipo" | "bot";
  text: string;
  createdAt: string;
  draft?: boolean;
}

interface UiAppointment {
  id: string;
  service: string;
  doctor: string;
  start_time: string;
  end_time: string;
  status: string;
  price: number;
}

interface UiConversation {
  id: string;
  cloud: boolean;
  contactName: string;
  contactPhone: string | null;
  metaSenderId?: string | null;
  channel: UiChannel;
  status: ConversationStatus;
  assignedTo: string | null;
  assignedRole: AssigneeRole | null;
  tags: string[];
  internalNotes: string;
  aiSummary: string | null;
  unread: boolean;
  requiresAdvisor: boolean;
  lastMessage: string;
  updatedAt: string;
  messages: UiMessage[];
  appointment: UiAppointment | null;
}

const STATUS_LABEL: Record<ConversationStatus, string> = {
  abierta: "Abierta",
  asignada: "Asignada",
  resuelta: "Resuelta",
};

const CHANNEL_LABEL: Record<UiChannel, string> = {
  whatsapp: "WhatsApp",
  facebook: "Messenger",
  instagram: "Instagram",
  tiktok: "TikTok",
};

const CHANNEL_DOT: Record<UiChannel, string> = {
  whatsapp: "bg-green-500",
  facebook: "bg-blue-500",
  instagram: "bg-purple-500",
  tiktok: "bg-slate-900",
};

const QUICK_REPLIES = [
  "¡Hola! Gracias por escribir a Dentiplus Mexicali. ¿En qué te puedo ayudar?",
  "Nuestros precios de bienvenida: valoración gratis, limpieza $250, limpieza profunda $350, resina chica $250, reconstrucción $400, brackets $400 al mes.",
  "Estamos en Plaza Pepys, Calzada Independencia y Blvd. López Mateos, segundo piso, local 5. Lunes a sábado de 9:00 a 18:00.",
  "Tu cita quedó registrada y pendiente de confirmar por la clínica. Te recomendamos llegar 15 minutos antes.",
  "¿Te sirve el horario que te propuse o prefieres otro día?",
];

const SUGGESTED_TAGS = ["Requiere asesor", "Primera vez", "Brackets", "Urgente", "Ya agendó"];

const RESCHEDULE_TIMES = [
  "09:00", "09:30", "10:00", "10:30", "11:00", "11:30", "12:00",
  "14:00", "14:30", "15:00", "15:30", "16:00", "16:30", "17:00",
];

const DIA = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

function fmtHora(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 16);
  return d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function fmtCita(startISO: string, endISO: string): string {
  const m = startISO.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return startISO;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const dur =
    endISO && endISO.length >= 16
      ? (Number(endISO.slice(11, 13)) * 60 + Number(endISO.slice(14, 16))) -
        (Number(m[4]) * 60 + Number(m[5]))
      : 0;
  return `${DIA[d.getDay()]} ${Number(m[3])} ${MES[Number(m[2]) - 1]} · ${m[4]}:${m[5]}${dur > 0 ? ` · ${dur} min` : ""}`;
}

function initials(name: string): string {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

function normalizeLocal(c: Conversation): UiConversation {
  const stored = c as unknown as Record<string, unknown>;
  const messages = (c.messages ?? []).map((m) => ({
    id: m.id,
    from: m.from,
    text: m.text,
    createdAt: m.createdAt,
    draft: m.draft,
  }));
  const lastPatient = [...messages].reverse().find((m) => m.from === "paciente");
  return {
    id: c.id,
    cloud: false,
    contactName: c.contactName,
    contactPhone: c.contactPhone,
    metaSenderId: c.metaSenderId,
    channel: c.channel,
    status: c.status,
    assignedTo: c.assignedTo,
    assignedRole: c.assignedRole,
    tags: Array.isArray(stored.tags) ? (stored.tags as string[]) : [],
    internalNotes: typeof stored.internalNotes === "string" ? (stored.internalNotes as string) : "",
    aiSummary: typeof stored.aiSummary === "string" ? (stored.aiSummary as string) : null,
    unread: !!lastPatient && messages[messages.length - 1]?.from === "paciente",
    requiresAdvisor: Array.isArray(stored.tags)
      ? (stored.tags as string[]).includes("Requiere asesor")
      : false,
    lastMessage: c.lastMessage,
    updatedAt: c.updatedAt,
    messages,
    appointment: null,
  };
}

function fromCloudRow(r: Record<string, unknown>): UiConversation {
  const messages = (Array.isArray(r.messages) ? r.messages : []) as Record<string, unknown>[];
  const appt = (r.appointment ?? null) as Record<string, unknown> | null;
  return {
    id: String(r.id),
    cloud: true,
    contactName: String(r.contact_name ?? "Sin nombre"),
    contactPhone: (r.contact_phone as string | null) ?? null,
    metaSenderId: (r.meta_sender_id as string | null) ?? null,
    channel: String(r.channel ?? "whatsapp") as UiChannel,
    status: String(r.status ?? "abierta") as ConversationStatus,
    assignedTo: (r.assigned_to as string | null) ?? null,
    assignedRole: (r.assigned_role as AssigneeRole | null) ?? null,
    tags: Array.isArray(r.tags) ? (r.tags as string[]) : [],
    internalNotes: String(r.internal_notes ?? ""),
    aiSummary: (r.ai_summary as string | null) ?? null,
    unread: Boolean(r.unread),
    requiresAdvisor: Boolean(r.requires_advisor),
    lastMessage: String(r.last_message ?? ""),
    updatedAt: String(r.updated_at ?? ""),
    messages: messages.map((m) => ({
      id: String(m.id),
      from: String(m.from) as UiMessage["from"],
      text: String(m.text ?? ""),
      createdAt: String(m.created_at ?? ""),
      draft: Boolean(m.draft),
    })),
    appointment: appt
      ? {
          id: String(appt.id),
          service: String(appt.service ?? ""),
          doctor: String(appt.doctor ?? ""),
          start_time: String(appt.start_time ?? ""),
          end_time: String(appt.end_time ?? ""),
          status: String(appt.status ?? ""),
          price: Number(appt.price ?? 0),
        }
      : null,
  };
}

function loadLocal(): UiConversation[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return (JSON.parse(raw) as Conversation[]).map(normalizeLocal);
  } catch {
    // Se siembran los ejemplos.
  }
  return exampleConversations(ORG_ID).map(normalizeLocal);
}

function localSummary(c: UiConversation): string {
  const patientMsgs = c.messages.filter((m) => m.from === "paciente");
  const lastPatient = patientMsgs[patientMsgs.length - 1];
  const last = c.messages[c.messages.length - 1];
  return [
    `${c.contactName} escribió ${patientMsgs.length} mensaje${patientMsgs.length === 1 ? "" : "s"} en esta conversación.`,
    lastPatient ? `Último mensaje del paciente: "${lastPatient.text.slice(0, 120)}"` : "Aún no hay mensajes del paciente.",
    last && last.from !== "paciente" ? "La última respuesta fue del equipo." : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function localSuggest(c: UiConversation): string {
  const lastPatient = [...c.messages].reverse().find((m) => m.from === "paciente");
  const t = (lastPatient?.text ?? "").toLowerCase();
  if (/precio|cuesta|cuánto|cuanto|costo/.test(t)) {
    return "Claro, estos son los precios de bienvenida: valoración gratis, limpieza $250, limpieza profunda $350, resina chica $250, reconstrucción $400 y brackets $400 al mes. ¿Cuál te interesa?";
  }
  if (/ubicaci|direcci|d[oó]nde|donde est|como llego|cómo llego/.test(t)) {
    return "Estamos en Plaza Pepys, Calzada Independencia y Blvd. López Mateos, segundo piso, local 5. Lunes a sábado de 9:00 a 18:00. ¿Te ayudo a agendar?";
  }
  if (/agendar|cita|apartar|reservar|quiero ir|me interesa/.test(t)) {
    return "¡Claro! Para agendarte necesito tu nombre y el tratamiento. ¿Qué día te viene mejor?";
  }
  if (/horario|hora|abren|cierran/.test(t)) {
    return "Atendemos de lunes a sábado de 9:00 a 18:00. ¿Te agendo en algún horario?";
  }
  if (/gracias/.test(t)) {
    return "¡Con gusto! Quedamos al pendiente. ¿Te ayudo con algo más?";
  }
  return "¡Hola! Gracias por escribir a Dentiplus Mexicali. ¿En qué te puedo ayudar?";
}

interface ChannelStatus {
  configured: boolean;
  message: string;
  webhook_url?: string;
}

export default function BandejaPage() {
  const [localConvs, setLocalConvs] = useState<UiConversation[]>([]);
  const [cloudConvs, setCloudConvs] = useState<UiConversation[] | null>(null);
  const [cloudStatus, setCloudStatus] = useState<"loading" | "ok" | "missing" | "error">("loading");
  const [cloudMessage, setCloudMessage] = useState("");
  const [crmAvailable, setCrmAvailable] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [tab, setTab] = useState<FilterTab>("todas");
  const [statusFilter, setStatusFilter] = useState<"todas" | ConversationStatus>("todas");
  const [channelFilter, setChannelFilter] = useState<"todas" | UiChannel>("todas");
  const [meta, setMeta] = useState<{ messenger: ChannelStatus; instagram: ChannelStatus } | null>(null);
  const [sendBusy, setSendBusy] = useState(false);
  const [sendResult, setSendResult] = useState("");
  const [resetBusy, setResetBusy] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  const [resetResult, setResetResult] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [noteResult, setNoteResult] = useState("");
  const [tagInput, setTagInput] = useState("");
  const [crmResult, setCrmResult] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNote, setAiNote] = useState("");
  const [apptBusy, setApptBusy] = useState(false);
  const [apptResult, setApptResult] = useState("");
  const [showReschedule, setShowReschedule] = useState(false);
  const [resDate, setResDate] = useState("");
  const [resTime, setResTime] = useState("10:00");

  const loadCloud = async () => {
    try {
      const store = loadStore();
      const res = await fetch(
        `/api/inbox/list?organization_id=${encodeURIComponent(store.org.id)}`,
        { headers: { Authorization: `Bearer ${store.org.excel_webhook_secret}` } }
      );
      const json = (await res.json()) as {
        ok?: boolean;
        message?: string;
        tables_missing?: boolean;
        crm_available?: boolean;
        conversations?: Record<string, unknown>[];
      };
      if (json.ok && Array.isArray(json.conversations)) {
        const rows = json.conversations.map(fromCloudRow);
        setCloudConvs(rows);
        setCloudStatus("ok");
        setCrmAvailable(Boolean(json.crm_available));
        setCloudMessage("");
        return rows;
      }
      setCloudConvs([]);
      setCrmAvailable(false);
      if (json.tables_missing) {
        setCloudStatus("missing");
        setCloudMessage(json.message ?? "La bandeja en la nube todavía no existe.");
      } else {
        setCloudStatus("error");
        setCloudMessage(json.message ?? "No se pudo leer la bandeja en la nube.");
      }
      return [];
    } catch (e) {
      setCloudConvs([]);
      setCloudStatus("error");
      setCloudMessage(`No se pudo leer la bandeja en la nube: ${String(e)}`);
      return [];
    }
  };

  useEffect(() => {
    const list = loadLocal();
    setLocalConvs(list);
    setSelectedId(list[0]?.id ?? null);
    fetch("/api/meta/status")
      .then((r) => r.json())
      .then((j) => setMeta(j as { messenger: ChannelStatus; instagram: ChannelStatus }))
      .catch(() => undefined);
    void loadCloud().then((rows) => {
      if (rows.length > 0) setSelectedId(rows[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const displayed = cloudStatus === "ok" && cloudConvs && cloudConvs.length > 0 ? cloudConvs : localConvs;
  const showingExamples = cloudStatus !== "ok" || !cloudConvs || cloudConvs.length === 0;
  const selected = displayed.find((c) => c.id === selectedId) ?? displayed[0] ?? null;

  const saveLocal = (next: UiConversation[]) => {
    setLocalConvs(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // localStorage lleno o bloqueado: la bandeja sigue en memoria.
    }
  };

  const updateDisplayed = (c: UiConversation, patch: Partial<UiConversation>) => {
    if (c.cloud) {
      setCloudConvs((prev) => (prev ?? []).map((x) => (x.id === c.id ? { ...x, ...patch } : x)));
    } else {
      saveLocal(localConvs.map((x) => (x.id === c.id ? { ...x, ...patch } : x)));
    }
  };

  const counts = {
    todas: displayed.length,
    no_leidas: displayed.filter((c) => c.unread).length,
    requieren_asesor: displayed.filter((c) => c.requiresAdvisor).length,
  };

  const visible = displayed.filter(
    (c) =>
      (tab === "todas" ||
        (tab === "no_leidas" && c.unread) ||
        (tab === "requieren_asesor" && c.requiresAdvisor)) &&
      (statusFilter === "todas" || c.status === statusFilter) &&
      (channelFilter === "todas" || c.channel === channelFilter)
  );

  const selectConversation = (c: UiConversation) => {
    setSelectedId(c.id);
    setResetConfirm(false);
    setResetResult("");
    setSendResult("");
    setCrmResult("");
    setNoteResult("");
    setApptResult("");
    setShowReschedule(false);
    setNoteDraft(c.internalNotes);
    setAiNote("");
    if (c.cloud && c.unread) {
      updateDisplayed(c, { unread: false });
      const store = loadStore();
      fetch("/api/inbox/crm", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${store.org.excel_webhook_secret}`,
        },
        body: JSON.stringify({
          organization_id: store.org.id,
          conversation_id: c.id,
          action: "mark_read",
        }),
      }).catch(() => undefined);
    }
  };

  useEffect(() => {
    if (selected) setNoteDraft(selected.internalNotes);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const crmCall = async (action: string, extra: Record<string, unknown> = {}) => {
    if (!selected || !selected.cloud) return null;
    const store = loadStore();
    const res = await fetch("/api/inbox/crm", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${store.org.excel_webhook_secret}`,
      },
      body: JSON.stringify({
        organization_id: store.org.id,
        conversation_id: selected.id,
        action,
        ...extra,
      }),
    });
    return (await res.json()) as { ok?: boolean; message?: string; conversation?: Record<string, unknown> };
  };

  const assign = async (name: string, role: "recepcionista" | "admin") => {
    if (!selected) return;
    if (selected.cloud) {
      const json = await crmCall("assign", { assigned_to: name, assigned_role: role });
      if (json?.ok) {
        updateDisplayed(selected, { status: "asignada", assignedTo: name, assignedRole: role });
        setCrmResult(`Asignada a ${name}.`);
      } else {
        setCrmResult(`No se pudo asignar: ${json?.message ?? "error desconocido"}`);
      }
      return;
    }
    updateDisplayed(selected, { status: "asignada", assignedTo: name, assignedRole: role });
  };

  const resolve = async () => {
    if (!selected) return;
    if (selected.cloud) {
      const json = await crmCall("resolve");
      if (json?.ok) {
        updateDisplayed(selected, { status: "resuelta" });
        setCrmResult("Marcada como resuelta.");
      } else {
        setCrmResult(`No se pudo marcar resuelta: ${json?.message ?? "error desconocido"}`);
      }
      return;
    }
    updateDisplayed(selected, { status: "resuelta" });
  };

  const reopen = async () => {
    if (!selected) return;
    if (selected.cloud) {
      const json = await crmCall("reopen");
      if (json?.ok) {
        updateDisplayed(selected, { status: "abierta", assignedTo: null, assignedRole: null });
        setCrmResult("Conversación reabierta.");
      } else {
        setCrmResult(`No se pudo reabrir: ${json?.message ?? "error desconocido"}`);
      }
      return;
    }
    updateDisplayed(selected, { status: "abierta", assignedTo: null, assignedRole: null });
  };

  const addTag = async (tag: string) => {
    const clean = tag.trim().slice(0, 40);
    if (!selected || !clean || selected.tags.includes(clean)) return;
    if (selected.cloud) {
      const json = await crmCall("tag", { tag: clean });
      if (json?.ok) {
        updateDisplayed(selected, { tags: [...selected.tags, clean] });
        setTagInput("");
        setCrmResult("");
      } else {
        setCrmResult(`No se pudo agregar la etiqueta: ${json?.message ?? "error desconocido"}`);
      }
      return;
    }
    updateDisplayed(selected, { tags: [...selected.tags, clean] });
    setTagInput("");
  };

  const removeTag = async (tag: string) => {
    if (!selected) return;
    if (selected.cloud) {
      const json = await crmCall("untag", { tag });
      if (json?.ok) {
        updateDisplayed(selected, { tags: selected.tags.filter((t) => t !== tag) });
      } else {
        setCrmResult(`No se pudo quitar la etiqueta: ${json?.message ?? "error desconocido"}`);
      }
      return;
    }
    updateDisplayed(selected, { tags: selected.tags.filter((t) => t !== tag) });
  };

  const saveNote = async () => {
    if (!selected) return;
    if (selected.cloud) {
      const json = await crmCall("note", { note: noteDraft });
      if (json?.ok) {
        updateDisplayed(selected, { internalNotes: noteDraft });
        setNoteResult("Nota guardada.");
      } else {
        setNoteResult(`No se pudo guardar la nota: ${json?.message ?? "error desconocido"}`);
      }
      return;
    }
    updateDisplayed(selected, { internalNotes: noteDraft });
    setNoteResult("Nota guardada en este aparato (ejemplo).");
  };

  const aiSummary = async () => {
    if (!selected || aiBusy) return;
    if (!selected.cloud) {
      updateDisplayed(selected, { aiSummary: localSummary(selected) });
      setAiNote("Resumen local (ejemplo, sin IA).");
      return;
    }
    setAiBusy(true);
    setAiNote("");
    try {
      const store = loadStore();
      const res = await fetch("/api/inbox/ai", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${store.org.excel_webhook_secret}`,
        },
        body: JSON.stringify({
          organization_id: store.org.id,
          conversation_id: selected.id,
          action: "summary",
        }),
      });
      const json = (await res.json()) as { ok?: boolean; modo?: string; result?: string; message?: string };
      if (json.ok && json.result) {
        updateDisplayed(selected, { aiSummary: json.result });
        setAiNote(
          json.modo === "local"
            ? "Resumen local: la IA no está disponible en el servidor."
            : `Resumen con IA (${json.modo === "ia-groq" ? "Groq" : "DeepSeek"}).`
        );
      } else {
        setAiNote(`No se pudo resumir: ${json.message ?? "error desconocido"}`);
      }
    } catch (e) {
      setAiNote(`No se pudo resumir: ${String(e)}`);
    } finally {
      setAiBusy(false);
    }
  };

  const aiSuggest = async () => {
    if (!selected || aiBusy) return;
    if (!selected.cloud) {
      setDraft(localSuggest(selected));
      setAiNote("Sugerencia local (ejemplo, sin IA).");
      return;
    }
    setAiBusy(true);
    setAiNote("");
    try {
      const store = loadStore();
      const res = await fetch("/api/inbox/ai", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${store.org.excel_webhook_secret}`,
        },
        body: JSON.stringify({
          organization_id: store.org.id,
          conversation_id: selected.id,
          action: "suggest",
        }),
      });
      const json = (await res.json()) as { ok?: boolean; modo?: string; result?: string; message?: string };
      if (json.ok && json.result) {
        setDraft(json.result);
        setAiNote(
          json.modo === "local"
            ? "Sugerencia local: la IA no está disponible en el servidor. Revísala antes de enviar."
            : `Sugerencia con IA (${json.modo === "ia-groq" ? "Groq" : "DeepSeek"}). Revísala antes de enviar.`
        );
      } else {
        setAiNote(`No se pudo sugerir: ${json.message ?? "error desconocido"}`);
      }
    } catch (e) {
      setAiNote(`No se pudo sugerir: ${String(e)}`);
    } finally {
      setAiBusy(false);
    }
  };

  const recipientOf = (c: UiConversation): string | null =>
    c.channel === "whatsapp" ? c.contactPhone : (c.metaSenderId ?? null);

  const channelConfigured = (channel: UiChannel): boolean => {
    if (channel === "facebook") return meta?.messenger.configured ?? false;
    if (channel === "instagram") return meta?.instagram.configured ?? false;
    if (channel === "tiktok") return false;
    return true;
  };

  const appendLocalMessage = (c: UiConversation, text: string, sent: boolean) => {
    const message: UiMessage = {
      id: `m-${Date.now()}`,
      from: "equipo",
      text,
      createdAt: new Date().toISOString(),
      draft: !sent,
    };
    updateDisplayed(c, {
      messages: [...c.messages, message],
      lastMessage: text,
      updatedAt: new Date().toISOString(),
    });
  };

  const saveDraft = (sent = false) => {
    if (!selected || !draft.trim()) return;
    appendLocalMessage(selected, draft.trim(), sent);
    setDraft("");
  };

  const resetLocal = () => {
    if (!selected) return;
    updateDisplayed(selected, {
      messages: [],
      lastMessage: "",
      status: "abierta",
      assignedTo: null,
      assignedRole: null,
      updatedAt: new Date().toISOString(),
    });
  };

  const resetConversation = async () => {
    if (!selected || resetBusy) return;
    setResetBusy(true);
    setResetResult("");
    try {
      if (!selected.cloud) {
        resetLocal();
        setResetResult("Conversación reiniciada en este aparato (ejemplo local). El historial se borró y el bot vuelve a empezar desde cero con este contacto.");
        return;
      }
      const store = loadStore();
      const res = await fetch("/api/inbox/reset", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${store.org.excel_webhook_secret}`,
        },
        body: JSON.stringify({
          organization_id: store.org.id,
          conversation_id: selected.id,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; message?: string };
      if (json.ok) {
        resetLocal();
        setResetResult(json.message ?? "Conversación reiniciada.");
      } else {
        setResetResult(`No se pudo reiniciar: ${json.message ?? "error desconocido"} El historial quedó intacto.`);
      }
    } catch (e) {
      setResetResult(`No se pudo reiniciar: ${String(e)} El historial quedó intacto.`);
    } finally {
      setResetBusy(false);
      setResetConfirm(false);
    }
  };

  const sendReply = async () => {
    if (!selected || !draft.trim() || sendBusy) return;
    const recipient = recipientOf(selected);
    if (!recipient) {
      setSendResult(
        `No se puede enviar por ${CHANNEL_LABEL[selected.channel]}: esta conversación no tiene destinatario guardado (teléfono o id de Meta). Se guardó como borrador.`
      );
      saveDraft();
      return;
    }
    if (!channelConfigured(selected.channel)) {
      setSendResult(
        selected.channel === "tiktok"
          ? "TikTok: pendiente de conectar — no hay cuenta Business conectada. Se guardó como borrador."
          : `${CHANNEL_LABEL[selected.channel]}: pendiente de conectar — faltan los tokens en Cloudflare. Se guardó como borrador.`
      );
      saveDraft();
      return;
    }
    setSendBusy(true);
    setSendResult("");
    try {
      const store = loadStore();
      const res = await fetch("/api/inbox/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${store.org.excel_webhook_secret}`,
        },
        body: JSON.stringify({
          organization_id: store.org.id,
          channel: selected.channel,
          recipient,
          text: draft.trim(),
          conversation_id: selected.cloud ? selected.id : undefined,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; message?: string };
      if (json.ok) {
        saveDraft(true);
        setSendResult(json.message ?? "Mensaje enviado.");
        if (selected.cloud) void loadCloud();
      } else {
        setSendResult(`No se envió: ${json.message ?? "error desconocido"} Se guardó como borrador.`);
        saveDraft();
      }
    } catch (e) {
      setSendResult(`No se envió: ${String(e)} Se guardó como borrador.`);
      saveDraft();
    } finally {
      setSendBusy(false);
    }
  };

  const confirmAppointment = async () => {
    if (!selected?.appointment || apptBusy) return;
    setApptBusy(true);
    setApptResult("");
    try {
      const store = loadStore();
      const res = await fetch("/api/appointments/status", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${store.org.excel_webhook_secret}`,
        },
        body: JSON.stringify({
          organization_id: store.org.id,
          appointment_id: selected.appointment.id,
          status: "confirmed",
        }),
      });
      const json = (await res.json()) as { ok?: boolean; message?: string };
      if (json.ok) {
        setApptResult(
          "Cita confirmada en Vincimia. Las confirmaciones por WhatsApp están apagadas por decisión de Salvador, así que no se mandó mensaje al paciente ni se creó evento en Google."
        );
        await loadCloud();
      } else {
        setApptResult(`No se pudo confirmar: ${json.message ?? "error desconocido"}`);
      }
    } catch (e) {
      setApptResult(`No se pudo confirmar: ${String(e)}`);
    } finally {
      setApptBusy(false);
    }
  };

  const rescheduleAppointment = async () => {
    if (!selected?.appointment || apptBusy || !resDate) return;
    setApptBusy(true);
    setApptResult("");
    try {
      const store = loadStore();
      const res = await fetch("/api/inbox/reschedule", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${store.org.excel_webhook_secret}`,
        },
        body: JSON.stringify({
          organization_id: store.org.id,
          appointment_id: selected.appointment.id,
          startISO: `${resDate}T${resTime}:00`,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; message?: string };
      if (json.ok) {
        setApptResult(`Cita reagendada al ${resDate} a las ${resTime}.`);
        setShowReschedule(false);
        await loadCloud();
      } else {
        setApptResult(`No se pudo reagendar: ${json.message ?? "error desconocido"}`);
      }
    } catch (e) {
      setApptResult(`No se pudo reagendar: ${String(e)}`);
    } finally {
      setApptBusy(false);
    }
  };

  const bookingLink = () => {
    const store = loadStore();
    return `${window.location.origin}/reserva/${store.org.slug}`;
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-indigo-950">Bandeja de equipo</h1>
        <p className="text-slate-600">
          WhatsApp, Messenger, Instagram y TikTok en un solo lugar. Solo
          WhatsApp está en vivo para Dentiplus (663 328 0701).{" "}
          {counts.todas} conversaciones · {counts.no_leidas} sin leer ·{" "}
          {counts.requieren_asesor} requieren asesor.
        </p>
        {cloudStatus === "loading" && (
          <p className="mt-2 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">
            Cargando conversaciones de la nube…
          </p>
        )}
        {cloudStatus === "missing" && (
          <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {cloudMessage} Abajo ves las conversaciones de ejemplo de este
            aparato, marcadas como “Ejemplo”. Las reales aparecerán aquí
            cuando los pacientes escriban por WhatsApp.
          </p>
        )}
        {cloudStatus === "error" && (
          <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {cloudMessage} Se muestran las conversaciones de ejemplo de este
            aparato, marcadas como “Ejemplo”.
          </p>
        )}
        {cloudStatus === "ok" && cloudConvs && cloudConvs.length === 0 && (
          <p className="mt-2 rounded-lg bg-teal-50 px-3 py-2 text-sm text-teal-800">
            La bandeja en la nube está vacía: todavía no hay conversaciones
            guardadas. Abajo ves ejemplos de este aparato para probar el
            panel; las conversaciones reales aparecerán cuando los pacientes
            escriban por WhatsApp.
          </p>
        )}
        {cloudStatus === "ok" && cloudConvs && cloudConvs.length > 0 && !crmAvailable && (
          <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Las conversaciones son reales, pero las etiquetas, notas y el
            resumen con IA no se guardan en la nube todavía: falta aplicar
            la migración 014_bandeja_crm.sql en Supabase.
          </p>
        )}
      </div>

      {/* Filtros */}
      <div className="flex flex-wrap items-center gap-2">
        {(["todas", "no_leidas", "requieren_asesor"] as const).map((f) => (
          <button
            key={f}
            onClick={() => setTab(f)}
            className={`rounded-full px-4 py-1.5 text-sm font-medium ${
              tab === f ? "bg-pink-600 text-white" : "bg-slate-100 text-slate-700"
            }`}
          >
            {f === "todas" ? `Todos (${counts.todas})` : f === "no_leidas" ? `No leídas (${counts.no_leidas})` : `Requieren asesor (${counts.requieren_asesor})`}
          </button>
        ))}
        <span className="mx-1 text-slate-300">|</span>
        {(["todas", "abierta", "asignada", "resuelta"] as const).map((f) => (
          <button
            key={f}
            onClick={() => setStatusFilter(f)}
            className={`rounded-full px-3 py-1 text-sm ${statusFilter === f ? "bg-purple-600 text-white" : "bg-slate-100"}`}
          >
            {f === "todas" ? "Todos los estados" : STATUS_LABEL[f]}
          </button>
        ))}
        <span className="mx-1 text-slate-300">|</span>
        {(["todas", "whatsapp", "facebook", "instagram", "tiktok"] as const).map((ch) => (
          <button
            key={ch}
            onClick={() => setChannelFilter(ch)}
            className={`rounded-full px-3 py-1 text-sm ${channelFilter === ch ? "bg-teal-600 text-white" : "bg-slate-100"}`}
          >
            {ch === "todas" ? "Todos los canales" : CHANNEL_LABEL[ch]}
          </button>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)_320px]">
        {/* Columna 1: Inbox */}
        <div className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Conversaciones</h2>
          {visible.length === 0 && (
            <p className="text-sm text-slate-500">No hay conversaciones en este filtro.</p>
          )}
          {visible.map((c) => (
            <button
              key={c.id}
              onClick={() => selectConversation(c)}
              className={`w-full rounded-xl border bg-white p-3 text-left ${
                selectedId === c.id ? "border-pink-500 ring-1 ring-pink-500" : ""
              }`}
            >
              <div className="flex items-center gap-2">
                <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${CHANNEL_DOT[c.channel]}`} />
                <strong className="truncate">{c.contactName}</strong>
                {c.unread && <span className="ml-auto shrink-0 rounded-full bg-pink-600 px-2 py-0.5 text-xs font-bold text-white">Nueva</span>}
              </div>
              <p className="mt-1 truncate text-sm text-slate-600">{c.lastMessage || "Sin mensajes"}</p>
              <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-slate-500">
                <span className="rounded-full bg-slate-100 px-2 py-0.5">{CHANNEL_LABEL[c.channel]}</span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5">{STATUS_LABEL[c.status]}</span>
                {c.requiresAdvisor && (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-800">Requiere asesor</span>
                )}
                {!c.cloud && (
                  <span className="rounded-full bg-slate-200 px-2 py-0.5">Ejemplo</span>
                )}
                <span className="ml-auto">{fmtHora(c.updatedAt)}</span>
              </p>
              {c.tags.length > 0 && (
                <p className="mt-1 flex flex-wrap gap-1">
                  {c.tags.map((t) => (
                    <span key={t} className="rounded-full bg-purple-100 px-2 py-0.5 text-xs text-purple-800">{t}</span>
                  ))}
                </p>
              )}
            </button>
          ))}
        </div>

        {/* Columna 2: conversación */}
        <div className="rounded-xl border bg-white">
          {selected ? (
            <>
              <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-pink-600 font-bold text-white">
                  {initials(selected.contactName)}
                </span>
                <div>
                  <h2 className="font-semibold text-indigo-950">{selected.contactName}</h2>
                  <p className="text-xs text-slate-500">
                    {CHANNEL_LABEL[selected.channel]} · {STATUS_LABEL[selected.status]}
                    {selected.assignedTo ? ` · ${selected.assignedTo} (${selected.assignedRole})` : " · Sin asignar"}
                    {selected.contactPhone ? ` · ${selected.contactPhone}` : ""}
                  </p>
                </div>
                {selected.requiresAdvisor && (
                  <span className="ml-auto rounded-full bg-amber-100 px-2 py-1 text-xs font-medium text-amber-800">
                    Requiere asesor
                  </span>
                )}
              </div>

              <div className="max-h-[480px] space-y-2 overflow-y-auto bg-slate-50 p-4">
                {selected.messages.length === 0 && (
                  <p className="text-sm text-slate-500">Sin mensajes todavía.</p>
                )}
                {selected.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`max-w-[85%] rounded-xl px-3 py-2 text-sm ${
                      m.from === "paciente"
                        ? "bg-white shadow-sm"
                        : m.from === "bot"
                          ? "ml-auto bg-teal-50 text-teal-900"
                          : "ml-auto bg-pink-600 text-white"
                    }`}
                  >
                    <p className={`text-xs font-medium ${m.from === "equipo" ? "text-pink-100" : "text-slate-500"}`}>
                      {m.from === "paciente" ? selected.contactName : m.from === "bot" ? "Bot" : "Equipo"}
                      {m.draft ? " · borrador, no enviado" : ""}
                      <span className="ml-2 font-normal">{fmtHora(m.createdAt)}</span>
                    </p>
                    <p className="whitespace-pre-wrap">{m.text}</p>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap gap-2 border-t px-4 py-3">
                <Button size="sm" variant="outline" onClick={() => assign("Recepción", "recepcionista")}>
                  Asignar a Recepción
                </Button>
                <Button size="sm" variant="outline" onClick={() => assign("Admin", "admin")}>
                  Asignar a Admin
                </Button>
                {selected.status !== "resuelta" ? (
                  <Button size="sm" onClick={resolve}>Marcar resuelta</Button>
                ) : (
                  <Button size="sm" variant="outline" onClick={reopen}>Reabrir</Button>
                )}
                {!resetConfirm ? (
                  <Button size="sm" variant="outline" onClick={() => setResetConfirm(true)}>
                    Reiniciar conversación
                  </Button>
                ) : (
                  <>
                    <span className="self-center text-sm text-red-700">
                      ¿Seguro? Se borra el historial y el bot vuelve a empezar desde cero con este contacto.
                    </span>
                    <Button size="sm" variant="danger" onClick={resetConversation} disabled={resetBusy}>
                      {resetBusy ? "Reiniciando…" : "Sí, reiniciar"}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setResetConfirm(false)}>
                      Cancelar
                    </Button>
                  </>
                )}
              </div>
              {resetResult && (
                <p className="mx-4 mb-2 rounded-lg bg-slate-100 p-2 text-xs text-slate-700">{resetResult}</p>
              )}
              {crmResult && (
                <p className="mx-4 mb-2 rounded-lg bg-slate-100 p-2 text-xs text-slate-700">{crmResult}</p>
              )}

              <div className="border-t px-4 py-3">
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={aiSuggest} disabled={aiBusy}>
                    {aiBusy ? "Pensando…" : "Sugerir respuesta con IA"}
                  </Button>
                  <span className="self-center text-xs text-slate-500">Respuestas rápidas:</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-1">
                  {QUICK_REPLIES.map((q, i) => (
                    <button
                      key={i}
                      onClick={() => setDraft(q)}
                      className="rounded-full bg-purple-50 px-2 py-1 text-left text-xs text-purple-800 hover:bg-purple-100"
                    >
                      {q.length > 60 ? `${q.slice(0, 60)}…` : q}
                    </button>
                  ))}
                </div>
                <label className="mt-3 block text-sm font-medium" htmlFor="respuesta">Escribir respuesta</label>
                <textarea
                  id="respuesta"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  rows={3}
                  placeholder="Escribe la respuesta al paciente…"
                  className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
                />
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" onClick={sendReply} disabled={!draft.trim() || sendBusy}>
                    {sendBusy ? "Enviando…" : `Enviar por ${CHANNEL_LABEL[selected.channel]}`}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => saveDraft()} disabled={!draft.trim()}>
                    Guardar borrador
                  </Button>
                </div>
                {sendResult && (
                  <p className="mt-2 rounded-lg bg-slate-100 p-2 text-xs text-slate-700">{sendResult}</p>
                )}
                {aiNote && (
                  <p className="mt-2 rounded-lg bg-purple-50 p-2 text-xs text-purple-800">{aiNote}</p>
                )}
                <p className="mt-1 text-xs text-slate-500">
                  {selected.channel === "tiktok"
                    ? "TikTok: pendiente de conectar — no hay cuenta Business conectada."
                    : sendWindowNote(selected.channel)} Guardar borrador no envía
                  nada: solo deja el texto listo en la conversación. La
                  sugerencia de IA se revisa antes de enviar.
                </p>
              </div>
            </>
          ) : (
            <p className="p-4 text-sm text-slate-500">Selecciona una conversación.</p>
          )}
        </div>

        {/* Columna 3: detalles, cita, etiquetas, notas */}
        <div className="space-y-4">
          {selected && (
            <>
              <div className="rounded-xl border bg-white p-4">
                <h2 className="font-semibold text-indigo-950">Detalles del contacto</h2>
                <div className="mt-3 flex items-center gap-3">
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-pink-600 text-lg font-bold text-white">
                    {initials(selected.contactName)}
                  </span>
                  <div>
                    <p className="font-semibold">{selected.contactName}</p>
                    <p className="text-sm text-slate-500">
                      {selected.contactPhone ?? "Sin teléfono"} · {CHANNEL_LABEL[selected.channel]}
                    </p>
                  </div>
                </div>
                <p className="mt-3 text-sm text-slate-700">
                  Estado: <strong>{STATUS_LABEL[selected.status]}</strong>
                  {selected.assignedTo ? ` · Asignada a ${selected.assignedTo} (${selected.assignedRole})` : " · Sin asignar"}
                </p>
              </div>

              <div className="rounded-xl border bg-white p-4">
                <h2 className="font-semibold text-indigo-950">Detalles de la cita</h2>
                {selected.appointment ? (
                  <div className="mt-3 rounded-xl bg-teal-50 p-3">
                    <p className="font-semibold text-teal-900">{selected.appointment.service || "Cita"}</p>
                    <p className="text-sm text-teal-800">
                      {fmtCita(selected.appointment.start_time, selected.appointment.end_time)}
                    </p>
                    {selected.appointment.doctor && (
                      <p className="text-sm text-teal-800">Doctor: {selected.appointment.doctor}</p>
                    )}
                    <p className="text-sm text-teal-800">
                      Estado: {selected.appointment.status === "confirmed" ? "Confirmada" : selected.appointment.status === "pending" ? "Pendiente" : selected.appointment.status}
                      {selected.appointment.price > 0 ? ` · $${selected.appointment.price}` : ""}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <a
                        href={bookingLink()}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-lg bg-purple-600 px-3 py-1.5 text-sm font-medium text-white"
                      >
                        + Agendar
                      </a>
                      {selected.appointment.status === "pending" && (
                        <Button size="sm" onClick={confirmAppointment} disabled={apptBusy}>
                          {apptBusy ? "Confirmando…" : "Confirmar"}
                        </Button>
                      )}
                      <Button size="sm" variant="outline" onClick={() => setShowReschedule((v) => !v)}>
                        Reagendar
                      </Button>
                    </div>
                    {showReschedule && (
                      <div className="mt-3 space-y-2 rounded-lg bg-white p-3">
                        <label className="block text-xs font-medium text-slate-600">
                          Fecha
                          <input
                            type="date"
                            value={resDate}
                            min={new Date().toISOString().slice(0, 10)}
                            onChange={(e) => setResDate(e.target.value)}
                            className="mt-1 w-full rounded-lg border px-2 py-1.5 text-sm"
                          />
                        </label>
                        <label className="block text-xs font-medium text-slate-600">
                          Hora
                          <select
                            value={resTime}
                            onChange={(e) => setResTime(e.target.value)}
                            className="mt-1 w-full rounded-lg border px-2 py-1.5 text-sm"
                          >
                            {RESCHEDULE_TIMES.map((t) => (
                              <option key={t} value={t}>{t}</option>
                            ))}
                          </select>
                        </label>
                        <Button size="sm" onClick={rescheduleAppointment} disabled={apptBusy || !resDate}>
                          {apptBusy ? "Moviendo…" : "Mover cita"}
                        </Button>
                      </div>
                    )}
                    {apptResult && (
                      <p className="mt-2 rounded-lg bg-white p-2 text-xs text-slate-700">{apptResult}</p>
                    )}
                  </div>
                ) : (
                  <div className="mt-3 rounded-xl bg-slate-50 p-3">
                    <p className="text-sm text-slate-600">
                      Sin cita próxima registrada para este contacto.
                    </p>
                    <a
                      href={bookingLink()}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-2 inline-block rounded-lg bg-purple-600 px-3 py-1.5 text-sm font-medium text-white"
                    >
                      + Agendar
                    </a>
                  </div>
                )}
              </div>

              <div className="rounded-xl border bg-white p-4">
                <h2 className="font-semibold text-indigo-950">Resumen con IA</h2>
                {selected.aiSummary ? (
                  <p className="mt-2 rounded-lg bg-purple-50 p-3 text-sm text-purple-900">{selected.aiSummary}</p>
                ) : (
                  <p className="mt-2 text-sm text-slate-500">Aún no hay resumen de esta conversación.</p>
                )}
                <Button size="sm" variant="outline" onClick={aiSummary} disabled={aiBusy} className="mt-2">
                  {aiBusy ? "Resumiendo…" : "Resumir con IA"}
                </Button>
              </div>

              <div className="rounded-xl border bg-white p-4">
                <h2 className="font-semibold text-indigo-950">Etiquetas</h2>
                <div className="mt-2 flex flex-wrap gap-1">
                  {selected.tags.map((t) => (
                    <span key={t} className="inline-flex items-center gap-1 rounded-full bg-purple-100 px-2 py-0.5 text-xs text-purple-800">
                      {t}
                      <button onClick={() => removeTag(t)} aria-label={`Quitar ${t}`} className="font-bold">×</button>
                    </span>
                  ))}
                  {selected.tags.length === 0 && (
                    <span className="text-sm text-slate-500">Sin etiquetas.</span>
                  )}
                </div>
                <div className="mt-2 flex gap-2">
                  <input
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") void addTag(tagInput); }}
                    placeholder="Nueva etiqueta…"
                    className="min-w-0 flex-1 rounded-lg border px-2 py-1.5 text-sm"
                  />
                  <Button size="sm" variant="outline" onClick={() => void addTag(tagInput)} disabled={!tagInput.trim()}>
                    Agregar
                  </Button>
                </div>
                <div className="mt-2 flex flex-wrap gap-1">
                  {SUGGESTED_TAGS.filter((t) => !selected.tags.includes(t)).map((t) => (
                    <button key={t} onClick={() => void addTag(t)} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs hover:bg-slate-200">
                      + {t}
                    </button>
                  ))}
                </div>
                {!crmAvailable && selected.cloud && (
                  <p className="mt-2 text-xs text-amber-700">
                    Las etiquetas se guardan en la nube solo si la migración 014 está aplicada; si no, se guardan en este aparato.
                  </p>
                )}
              </div>

              <div className="rounded-xl border bg-white p-4">
                <h2 className="font-semibold text-indigo-950">Notas internas</h2>
                <p className="text-xs text-slate-500">Solo las ve el equipo, nunca el paciente.</p>
                <textarea
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  rows={3}
                  placeholder="Ej. Prefiere citas por la mañana…"
                  className="mt-2 w-full rounded-lg border bg-amber-50 px-3 py-2 text-sm"
                />
                <Button size="sm" variant="outline" onClick={saveNote} className="mt-2">
                  Guardar nota
                </Button>
                {noteResult && (
                  <p className="mt-2 rounded-lg bg-slate-100 p-2 text-xs text-slate-700">{noteResult}</p>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <div className="rounded-xl border bg-white p-4">
        <h2 className="font-semibold">Canales</h2>
        <ul className="mt-2 space-y-2 text-sm text-slate-700">
          <li>
            <strong>WhatsApp</strong> — En vivo en el 663 328 0701. Los
            mensajes que llegan por el webhook se guardan en la bandeja en
            la nube.{" "}
            <span className="text-slate-500">Webhook: /api/webhook/whatsapp</span>
          </li>
          <li>
            <strong>Messenger</strong> —{" "}
            {meta
              ? meta.messenger.configured
                ? "Configurado en el servidor. Falta autorizar la página en Meta y verificar el webhook."
                : meta.messenger.message
              : "Cargando estado…"}{" "}
            <span className="text-slate-500">
              Webhook: <code className="rounded bg-slate-100 px-1">/api/webhook/messenger</code>
            </span>
          </li>
          <li>
            <strong>Instagram</strong> —{" "}
            {meta
              ? meta.instagram.configured
                ? "Configurado en el servidor. Falta autorizar la cuenta en Meta y verificar el webhook."
                : meta.instagram.message
              : "Cargando estado…"}{" "}
            <span className="text-slate-500">
              Webhook: <code className="rounded bg-slate-100 px-1">/api/webhook/instagram</code>
            </span>
          </li>
          <li>
            <strong>TikTok</strong> — Pendiente de conectar: no hay cuenta
            Business conectada ni tokens en Cloudflare.{" "}
            <span className="text-slate-500">
              Webhook: <code className="rounded bg-slate-100 px-1">/api/webhook/tiktok</code>
            </span>
          </li>
        </ul>
        <p className="mt-2 text-xs text-slate-500">
          Los mensajes de Messenger e Instagram llegan a esta bandeja
          cuando su webhook está verificado en Meta y la página/cuenta
          está registrada para el negocio (migración 009). Sin eso, la
          bandeja muestra los ejemplos y nada se finge como conectado.
        </p>
      </div>
    </div>
  );
}
