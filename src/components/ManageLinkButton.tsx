// Botón para copiar el link de gestión de una cita (cancelar /
// reagendar). Solo para citas que viven en la nube: el link se acuña
// en el servidor con el secreto de la org (el panel lo manda como
// Bearer, igual que al borrar o enviar a la hoja). El link lleva el
// código de la cita y va en la descripción del evento de Google.
"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

export function ManageLinkButton({
  organizationId,
  secret,
  appointmentId,
  disabled,
}: {
  organizationId: string;
  secret: string;
  appointmentId: string;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const copy = async () => {
    setBusy(true);
    setMsg("");
    try {
      const res = await fetch(
        `/api/appointments/manage?mint=1&organization_id=${encodeURIComponent(
          organizationId
        )}&appointment_id=${encodeURIComponent(appointmentId)}`,
        { headers: { Authorization: `Bearer ${secret}` } }
      );
      const json = (await res.json()) as {
        ok?: boolean;
        url?: string;
        message?: string;
      };
      if (!json.ok || !json.url) {
        setMsg(json.message ?? "No se pudo generar el link.");
      } else {
        await navigator.clipboard.writeText(json.url);
        setMsg("Link copiado ✓");
      }
    } catch {
      setMsg("No se pudo generar el link.");
    }
    setBusy(false);
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" onClick={copy} disabled={disabled || busy}>
        {busy ? "Generando…" : "Copiar link de gestión"}
      </Button>
      {msg && (
        <span
          className={
            msg.startsWith("Link copiado")
              ? "text-xs font-medium text-green-700"
              : "text-xs font-medium text-red-700"
          }
        >
          {msg}
        </span>
      )}
    </span>
  );
}
