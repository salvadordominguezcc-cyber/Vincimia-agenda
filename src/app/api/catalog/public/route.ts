// Catálogo público para el link de reserva: lo que el paciente
// necesita ver para agendar (servicios y doctores activos, datos del
// negocio). GET /api/catalog/public?slug=...
// Público, sin secreto: solo devuelve nombre, duración, precio,
// especialidad, color y horarios. NO devuelve teléfonos de promotores,
// correos, tokens ni secretos.

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import { fetchOrgForCatalog } from "@/lib/server-catalog";
import type { Doctor } from "@/lib/types";

export async function GET(req: Request) {
  const supabase = supabaseServer();
  if (!supabase) {
    return Response.json({ ok: false, message: "Supabase no configurado." }, { status: 503 });
  }
  const url = new URL(req.url);
  const slug = (url.searchParams.get("slug") ?? "").trim().toLowerCase();
  if (!slug) {
    return Response.json({ ok: false, message: "Falta el enlace del negocio." }, { status: 400 });
  }
  const org = await fetchOrgForCatalog(supabase, "slug", slug);
  if (!org) {
    return Response.json({ ok: false, message: "Negocio no encontrado." }, { status: 404 });
  }
  const [services, doctors] = await Promise.all([
    supabase
      .from("services")
      .select("id, organization_id, name, duration_minutes, price, follow_up_days, active, created_at")
      .eq("organization_id", org.id)
      .eq("active", true),
    // select("*") a propósito: si la nube aún no tiene la columna
    // requires_deposit (migración 002 sin aplicar), pedirla por
    // nombre tumba toda la lista y el link se queda sin doctores.
    // Con * la fila llega sin ese dato y se toma como "sin anticipo".
    supabase
      .from("doctors")
      .select("*")
      .eq("organization_id", org.id)
      .eq("active", true),
  ]);
  return Response.json({
    ok: true,
    org,
    services: services.data ?? [],
    doctors: (doctors.data ?? []).map((d) => {
      const doctor = d as unknown as Doctor;
      return {
        ...doctor,
        requires_deposit: Boolean(doctor.requires_deposit),
        schedule: Array.isArray(doctor.schedule) ? doctor.schedule : [],
      };
    }),
  });
}
