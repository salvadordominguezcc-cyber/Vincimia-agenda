// Lista las conversaciones reales de la bandeja en la nube.
// GET /api/inbox/list?organization_id=...
// Authorization: Bearer <excel_webhook_secret de la organización>
// Devuelve las conversaciones (tablas de la migración 006/014) con
// sus mensajes, la próxima cita del contacto y los conteos de los
// filtros. Solo lectura.
// Si las tablas no existen todavía (falta aplicar la migración 014
// en Supabase), responde ok:false con tables_missing:true y el panel
// lo dice claro en vez de inventar conversaciones. Si la 014 no está
// aplicada pero la 006 sí, las etiquetas/notas/resumen se devuelven
// vacíos y crm_available:false.

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import { clinicWallISO } from "@/lib/clinic-time";

const MISSING_TABLE =
  /does not exist|42P01|PGRST205|schema cache|could not find the table/i;
const MISSING_COLUMN = /column .* does not exist|42703|PGRST204/i;

// PostgREST devuelve el código (PGRST205/42703) en error.code y el
// texto en error.message: hay que mirar los dos, porque el mensaje
// solo ("Could not find the table ... in the schema cache") no trae
// ni "does not exist" ni el código.
const errText = (e: { code?: string; message?: string } | null) =>
  `${e?.code ?? ""} ${e?.message ?? ""}`;

const ADVISOR_RE =
  /hablar con (una persona|alguien|un humano|un asesor)|quiero hablar|p[aá]same con|me pasas con|un asesor|persona real|encargado/i;

interface RawConversation {
  id: string;
  contact_name: string;
  contact_phone: string | null;
  meta_sender_id?: string | null;
  channel: string;
  status: string;
  assigned_to: string | null;
  assigned_role: string | null;
  last_message: string | null;
  updated_at: string;
}

interface RawMessage {
  id: string;
  conversation_id: string;
  sender: string;
  text: string;
  is_draft: boolean;
  created_at: string;
}

export async function GET(req: Request) {
  const supabase = supabaseServer();
  if (!supabase) {
    return Response.json({ ok: false, message: "Supabase no configurado." }, { status: 503 });
  }
  const url = new URL(req.url);
  const organizationId = url.searchParams.get("organization_id") ?? "";
  const secret = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!organizationId || !secret) {
    return Response.json(
      { ok: false, message: "Faltan organization_id o el secreto Bearer." },
      { status: 400 }
    );
  }
  const { data: secretOk } = await supabase
    .from("organizations")
    .select("id")
    .eq("id", organizationId)
    .eq("excel_webhook_secret", secret)
    .single();
  if (!secretOk) {
    return Response.json({ ok: false, message: "Secreto inválido." }, { status: 401 });
  }

  // 1) Conversaciones (columnas base de la 006). Si la tabla no
  // existe, se dice claro: falta la migración 014.
  const { data: convRows, error: convError } = await supabase
    .from("conversations")
    .select(
      "id, contact_name, contact_phone, channel, status, assigned_to, assigned_role, last_message, updated_at"
    )
    .eq("organization_id", organizationId)
    .order("updated_at", { ascending: false })
    .limit(100);
  if (convError) {
    if (MISSING_TABLE.test(errText(convError))) {
      return Response.json({
        ok: false,
        tables_missing: true,
        message:
          "La bandeja en la nube todavía no existe: falta aplicar la migración 014_bandeja_crm.sql en Supabase (SQL Editor). Mientras tanto, el panel muestra los ejemplos.",
      });
    }
    return Response.json({ ok: false, message: convError.message }, { status: 500 });
  }
  const convs = (convRows ?? []) as RawConversation[];
  const ids = convs.map((c) => c.id);

  // 2) Columnas CRM de la 014 (etiquetas, notas, resumen, lectura).
  // Si la 014 no está aplicada, se sigue sin ellas.
  let crmAvailable = true;
  const crmById = new Map<
    string,
    { tags: string[]; internal_notes: string; ai_summary: string | null; last_read_at: string | null }
  >();
  if (ids.length > 0) {
    const { data: crmRows, error: crmError } = await supabase
      .from("conversations")
      .select("id, tags, internal_notes, ai_summary, last_read_at")
      .in("id", ids);
    if (crmError) {
      if (MISSING_COLUMN.test(errText(crmError))) {
        crmAvailable = false;
      } else {
        return Response.json({ ok: false, message: crmError.message }, { status: 500 });
      }
    } else {
      for (const r of (crmRows ?? []) as Record<string, unknown>[]) {
        crmById.set(String(r.id), {
          tags: Array.isArray(r.tags) ? (r.tags as string[]) : [],
          internal_notes: String(r.internal_notes ?? ""),
          ai_summary: (r.ai_summary as string | null) ?? null,
          last_read_at: (r.last_read_at as string | null) ?? null,
        });
      }
    }
  }

  // 3) Mensajes de esas conversaciones (últimos 50 por conversación).
  const messagesByConv = new Map<string, RawMessage[]>();
  if (ids.length > 0) {
    const { data: msgRows, error: msgError } = await supabase
      .from("inbox_messages")
      .select("id, conversation_id, sender, text, is_draft, created_at")
      .in("conversation_id", ids)
      .order("created_at", { ascending: true })
      .limit(5000);
    if (msgError) {
      if (MISSING_TABLE.test(errText(msgError))) {
        return Response.json({
          ok: false,
          tables_missing: true,
          message:
            "La bandeja en la nube todavía no existe: falta aplicar la migración 014_bandeja_crm.sql en Supabase (SQL Editor).",
        });
      }
      return Response.json({ ok: false, message: msgError.message }, { status: 500 });
    }
    for (const m of (msgRows ?? []) as RawMessage[]) {
      const list = messagesByConv.get(m.conversation_id) ?? [];
      list.push(m);
      messagesByConv.set(m.conversation_id, list);
    }
  }

  // 4) Próxima cita por contacto: se busca el contacto por teléfono
  // y su cita pendiente/confirmada más cercana, con servicio y doctor.
  const phones = [...new Set(convs.map((c) => c.contact_phone).filter((p): p is string => !!p))];
  const contactByPhone = new Map<string, { id: string; full_name: string }>();
  if (phones.length > 0) {
    const { data: contacts } = await supabase
      .from("contacts")
      .select("id, full_name, phone")
      .eq("organization_id", organizationId)
      .in("phone", phones);
    for (const ct of (contacts ?? []) as Record<string, unknown>[]) {
      contactByPhone.set(String(ct.phone), {
        id: String(ct.id),
        full_name: String(ct.full_name ?? ""),
      });
    }
  }
  const contactIds = [...contactByPhone.values()].map((c) => c.id);
  const apptByContact = new Map<string, Record<string, unknown>>();
  if (contactIds.length > 0) {
    const nowISO = new Date().toISOString();
    const { data: appts } = await supabase
      .from("appointments")
      .select("id, contact_id, service_id, doctor_id, start_time, end_time, status, price")
      .eq("organization_id", organizationId)
      .in("contact_id", contactIds)
      .in("status", ["pending", "confirmed", "on_hold"])
      .gte("start_time", nowISO)
      .order("start_time", { ascending: true })
      .limit(200);
    for (const a of (appts ?? []) as Record<string, unknown>[]) {
      const cid = String(a.contact_id);
      if (!apptByContact.has(cid)) apptByContact.set(cid, a);
    }
  }
  const [services, doctors] = await Promise.all([
    supabase.from("services").select("id, name").eq("organization_id", organizationId),
    supabase.from("doctors").select("id, full_name").eq("organization_id", organizationId),
  ]);
  const serviceName = new Map<string, string>(
    ((services.data ?? []) as Record<string, unknown>[]).map((s) => [String(s.id), String(s.name ?? "")])
  );
  const doctorName = new Map<string, string>(
    ((doctors.data ?? []) as Record<string, unknown>[]).map((d) => [String(d.id), String(d.full_name ?? "")])
  );

  const out = convs.map((c) => {
    const crm = crmById.get(c.id) ?? { tags: [], internal_notes: "", ai_summary: null, last_read_at: null };
    const messages = (messagesByConv.get(c.id) ?? []).slice(-50);
    const last = messages[messages.length - 1] ?? null;
    const unread =
      !!last &&
      last.sender === "paciente" &&
      (!crm.last_read_at || last.created_at > crm.last_read_at);
    const lastPatientText =
      [...messages].reverse().find((m) => m.sender === "paciente")?.text ?? "";
    const requiresAdvisor =
      crm.tags.includes("Requiere asesor") || ADVISOR_RE.test(lastPatientText);
    const contact = c.contact_phone ? contactByPhone.get(c.contact_phone) : undefined;
    const appt = contact ? apptByContact.get(contact.id) : undefined;
    return {
      id: c.id,
      contact_name: c.contact_name,
      contact_phone: c.contact_phone,
      meta_sender_id: (c as { meta_sender_id?: string | null }).meta_sender_id ?? null,
      channel: c.channel,
      status: c.status,
      assigned_to: c.assigned_to,
      assigned_role: c.assigned_role,
      tags: crm.tags,
      internal_notes: crm.internal_notes,
      ai_summary: crm.ai_summary,
      last_read_at: crm.last_read_at,
      last_message: c.last_message ?? last?.text ?? "",
      updated_at: c.updated_at,
      unread,
      requires_advisor: requiresAdvisor,
      messages: messages.map((m) => ({
        id: m.id,
        from: m.sender,
        text: m.text,
        created_at: m.created_at,
        draft: m.is_draft,
      })),
      appointment: appt
        ? {
            id: String(appt.id),
            service: serviceName.get(String(appt.service_id)) ?? "",
            doctor: appt.doctor_id ? doctorName.get(String(appt.doctor_id)) ?? "" : "",
            start_time: clinicWallISO(String(appt.start_time)),
            end_time: clinicWallISO(String(appt.end_time)),
            status: String(appt.status),
            price: Number(appt.price ?? 0),
          }
        : null,
    };
  });

  return Response.json({
    ok: true,
    tables_missing: false,
    crm_available: crmAvailable,
    counts: {
      todas: out.length,
      no_leidas: out.filter((c) => c.unread).length,
      requieren_asesor: out.filter((c) => c.requires_advisor).length,
    },
    conversations: out,
  });
}
