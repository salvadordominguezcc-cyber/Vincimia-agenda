// Horarios libres para la reserva por chat (sin link).
// GET /api/chat-booking/slots?slug=clinica-dentiplus&servicio=resina_chica&fecha=2026-12-09
// La usa el formulario dentro de Messenger (webview) para llenar
// las horas. Pública, sin secreto: solo devuelve horas libres.

export const runtime = "edge";

import { supabaseServer } from "@/lib/supabase";
import {
  chatServiceByKey,
  freeSlotsForDay,
} from "@/lib/server-chat-booking";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const servicio = url.searchParams.get("servicio") ?? "";
  const fecha = url.searchParams.get("fecha") ?? "";
  const service = chatServiceByKey(servicio);
  if (!service || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    return Response.json(
      { ok: false, message: "Faltan el tratamiento o la fecha." },
      { status: 400 }
    );
  }
  const supabase = supabaseServer();
  if (!supabase) {
    return Response.json(
      { ok: false, message: "Supabase no configurado en el servidor." },
      { status: 503 }
    );
  }
  const res = await freeSlotsForDay(supabase, fecha, servicio);
  if (!res.ok) {
    return Response.json({ ok: false, message: res.mensaje }, { status: 400 });
  }
  return Response.json({
    ok: true,
    servicio: service.label,
    precio: service.price,
    fecha,
    huecos: res.huecos.map((h) => ({
      hora_inicio: h.horaInicio,
      hora_fin: h.horaFin,
      lugar: h.lugar,
    })),
  });
}
