// Doctores en la nube (panel → Supabase).
// POST /api/catalog/doctors  { organization_id, doctor: {...} }
// Guarda (agregar o editar) un doctor: nombre, especialidad, color,
// si solo atiende con anticipo, horarios (medio turno o turno
// completo, por día) y si está activo. Si ya existe uno con el mismo
// nombre, se actualiza ese y no se duplica.
// DELETE /api/catalog/doctors  { organization_id, doctor_id }
// Borra al doctor de la nube. El panel solo lo llama cuando el doctor
// no tiene citas (si tiene, se pausa en vez de borrar).
// Authorization: Bearer <excel_webhook_secret de la organización>

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import {
  authSecret,
  deleteDoctor,
  upsertDoctor,
  verifyOrgSecret,
  type DoctorInput,
} from "@/lib/server-catalog";

async function authorized(req: Request, organizationId: string) {
  const supabase = supabaseServer();
  if (!supabase) return { supabase: null, error: "Supabase no configurado." };
  if (!organizationId || !(await verifyOrgSecret(supabase, organizationId, authSecret(req)))) {
    return { supabase: null, error: "Secreto inválido u organización no encontrada." };
  }
  return { supabase, error: null };
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, message: "JSON inválido." }, { status: 400 });
  }
  const organizationId = String(body.organization_id ?? "");
  const { supabase, error } = await authorized(req, organizationId);
  if (!supabase || error) {
    return Response.json(
      { ok: false, message: error ?? "Supabase no configurado." },
      { status: error === "Supabase no configurado." ? 503 : 401 }
    );
  }
  const result = await upsertDoctor(supabase, organizationId, (body.doctor ?? {}) as DoctorInput);
  if (!result.ok) {
    return Response.json({ ok: false, message: result.error }, { status: 400 });
  }
  return Response.json({ ok: true, doctor: result.row, created: result.created });
}

export async function DELETE(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, message: "JSON inválido." }, { status: 400 });
  }
  const organizationId = String(body.organization_id ?? "");
  const doctorId = String(body.doctor_id ?? "");
  if (!doctorId) {
    return Response.json({ ok: false, message: "Falta el doctor." }, { status: 400 });
  }
  const { supabase, error } = await authorized(req, organizationId);
  if (!supabase || error) {
    return Response.json(
      { ok: false, message: error ?? "Supabase no configurado." },
      { status: error === "Supabase no configurado." ? 503 : 401 }
    );
  }
  const result = await deleteDoctor(supabase, organizationId, doctorId);
  if (!result.ok) {
    return Response.json({ ok: false, message: result.error }, { status: 500 });
  }
  return Response.json({ ok: true, message: "Doctor borrado." });
}
