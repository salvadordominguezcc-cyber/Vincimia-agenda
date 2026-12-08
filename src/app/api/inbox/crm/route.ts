// Acciones CRM sobre una conversación de la nube.
// POST /api/inbox/crm  { organization_id, conversation_id, action, ... }
// Authorization: Bearer <excel_webhook_secret de la organización>
// action: assign | resolve | reopen | tag | untag | note | mark_read
// Solo escribe en la nube; las conversaciones de ejemplo del panel
// siguen manejándose en local. Las acciones tag/untag/note/mark_read
// necesitan las columnas de la migración 014; si no están aplicadas,
// responden ok:false explicándolo, sin romper nada.

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";

const MISSING_COLUMN = /column .* does not exist|42703|PGRST204/i;

// PostgREST trae el código (42703) en error.code y el texto en
// error.message: se miran los dos.
const errText = (e: { code?: string; message?: string } | null) =>
  `${e?.code ?? ""} ${e?.message ?? ""}`;
const CRM_MISSING_MESSAGE =
  "Falta aplicar la migración 014_bandeja_crm.sql en Supabase para guardar etiquetas, notas y lectura.";

export async function POST(req: Request) {
  const supabase = supabaseServer();
  if (!supabase) {
    return Response.json({ ok: false, message: "Supabase no configurado." }, { status: 503 });
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, message: "JSON inválido." }, { status: 400 });
  }
  const organizationId = String(body.organization_id ?? "");
  const conversationId = String(body.conversation_id ?? "");
  const action = String(body.action ?? "");
  const secret = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!organizationId || !conversationId || !action || !secret) {
    return Response.json(
      { ok: false, message: "Faltan organization_id, conversation_id, action o el secreto Bearer." },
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
  const { data: conv, error: convError } = await supabase
    .from("conversations")
    .select("id")
    .eq("id", conversationId)
    .eq("organization_id", organizationId)
    .single();
  if (convError || !conv) {
    return Response.json(
      { ok: false, message: "Esa conversación no existe en la nube." },
      { status: 404 }
    );
  }

  let patch: Record<string, unknown> = {};
  if (action === "assign") {
    const assignedTo = String(body.assigned_to ?? "");
    const role = String(body.assigned_role ?? "");
    if (!assignedTo || !["recepcionista", "admin"].includes(role)) {
      return Response.json(
        { ok: false, message: "Faltan assigned_to y assigned_role (recepcionista o admin)." },
        { status: 400 }
      );
    }
    patch = { assigned_to: assignedTo, assigned_role: role, status: "asignada" };
  } else if (action === "resolve") {
    patch = { status: "resuelta" };
  } else if (action === "reopen") {
    patch = { status: "abierta", assigned_to: null, assigned_role: null };
  } else if (action === "tag" || action === "untag") {
    const tag = String(body.tag ?? "").trim().slice(0, 40);
    if (!tag) {
      return Response.json({ ok: false, message: "Falta tag." }, { status: 400 });
    }
    const { data: row, error: readError } = await supabase
      .from("conversations")
      .select("tags")
      .eq("id", conversationId)
      .single();
    if (readError) {
      if (MISSING_COLUMN.test(errText(readError))) {
        return Response.json({ ok: false, message: CRM_MISSING_MESSAGE }, { status: 409 });
      }
      return Response.json({ ok: false, message: readError.message }, { status: 500 });
    }
    const current = Array.isArray((row as { tags?: unknown }).tags)
      ? ((row as { tags: string[] }).tags as string[])
      : [];
    const next =
      action === "tag"
        ? [...new Set([...current, tag])]
        : current.filter((t) => t !== tag);
    patch = { tags: next };
  } else if (action === "note") {
    patch = { internal_notes: String(body.note ?? "").slice(0, 2000) };
  } else if (action === "mark_read") {
    patch = { last_read_at: new Date().toISOString() };
  } else {
    return Response.json({ ok: false, message: "Acción no válida." }, { status: 400 });
  }

  const { data, error } = await supabase
    .from("conversations")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", conversationId)
    .eq("organization_id", organizationId)
    .select("id, status, assigned_to, assigned_role, tags, internal_notes, last_read_at")
    .single();
  if (error) {
    if (MISSING_COLUMN.test(errText(error))) {
      return Response.json({ ok: false, message: CRM_MISSING_MESSAGE }, { status: 409 });
    }
    return Response.json({ ok: false, message: error.message }, { status: 500 });
  }
  return Response.json({ ok: true, conversation: data });
}
