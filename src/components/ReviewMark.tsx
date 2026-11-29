"use client";

import { Button } from "@/components/ui/button";

/** Insignia "Revisar": la cita sigue viva, pero su fila se borró en
 *  la hoja de promotores y Salvador tiene que revisarla (la promotora
 *  pudo borrar la celda por accidente). La marca vive en las notas de
 *  la cita (la pone POST /api/sheets/notify-delete); el panel solo la
 *  muestra y la quita cuando ya se revisó. */

export function ReviewBadge() {
  return (
    <span className="rounded-full bg-red-100 px-2 py-1 text-xs font-medium text-red-800">
      Revisar: borrado en la hoja
    </span>
  );
}

export function ReviewMark({ onClear }: { onClear: () => void }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <ReviewBadge />
      <Button size="sm" variant="outline" onClick={onClear}>
        Quitar marca
      </Button>
    </span>
  );
}
