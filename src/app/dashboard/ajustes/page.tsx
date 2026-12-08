// Ajustes — Datos de tu negocio y borrar los datos de ejemplo.
// Lenguaje normal en toda la pantalla: nada de "slug", "buffer" ni
// jerga técnica a la vista. Los valores técnicos (slug, buffer_minutes,
// connected_google_email) solo viven dentro del código y en Supabase.
//
// Qué hace al guardar: actualiza el negocio aquí mismo (localStorage)
// para que el cambio se vea de inmediato, y también en la nube por la
// ruta /api/catalog/org (con el secreto del negocio, como las citas).
// Al entrar, los datos de la nube mandan: nombre, enlace, tiempo entre
// citas, descanso y correo de Google vienen de Supabase.
// Al borrar los datos de ejemplo NO se borra el negocio ni la cuenta.

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  cleanDemoSeedData,
  contactName,
  deleteTestItems,
  doctorName,
  fmtDate,
  fmtTime,
  isUuidId,
  listTestItems,
  loadStore,
  saveStore,
  serviceName,
  type StoreData,
  type TestItemKind,
} from "@/lib/store";
import {
  DEMO_SEED_APPOINTMENT_IDS,
  DEMO_SEED_CONTACT_IDS,
  DEMO_SEED_DOCTOR_IDS,
  DEMO_SEED_PROMOTER_IDS,
  DEMO_SEED_SERVICE_IDS,
} from "@/lib/demo-data";
import {
  applyCatalogIds,
  applyCloudIds,
  fetchCatalog,
  fetchCloudAppointments,
  isCloudId,
  localOnlyAppointments,
  mergeCatalogIntoStore,
  mergeCloudIntoStore,
  saveOrgToCloud,
  uploadCatalogToCloud,
  uploadSelectedAppointments,
} from "@/lib/cloud-sync";
import { supabaseBrowser, supabaseConfigured } from "@/lib/supabase";
import { slugify, STATUS_LABEL } from "@/lib/types";

const LINK_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Grupos del selector "Borrar datos de prueba", en el orden en
 *  que se muestran. */
const TEST_GROUP_TITLES: {
  kind: TestItemKind;
  title: string;
  singular: string;
  plural: string;
}[] = [
  { kind: "appointments", title: "Citas", singular: "cita", plural: "citas" },
  { kind: "contacts", title: "Clientes", singular: "cliente", plural: "clientes" },
  { kind: "services", title: "Servicios", singular: "servicio", plural: "servicios" },
  { kind: "doctors", title: "Doctores", singular: "doctor", plural: "doctores" },
  { kind: "promoters", title: "Promotores", singular: "promotor", plural: "promotores" },
];

/** "2 citas, 1 servicio" para la doble confirmación. */
function summarizeTestItems(items: { kind: TestItemKind }[]): string {
  const parts: string[] = [];
  for (const g of TEST_GROUP_TITLES) {
    const n = items.filter((t) => t.kind === g.kind).length;
    if (n > 0) parts.push(`${n} ${n === 1 ? g.singular : g.plural}`);
  }
  return parts.join(", ");
}

export default function AjustesPage() {
  const [data, setData] = useState<StoreData | null>(null);
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  const [gap, setGap] = useState("15");
  const [breakStart, setBreakStart] = useState("");
  const [breakEnd, setBreakEnd] = useState("");
  const [googleEmail, setGoogleEmail] = useState("");
  const [address, setAddress] = useState("");
  const [hoursText, setHoursText] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearMessage, setClearMessage] = useState("");
  // Sincronización con la nube: subir las citas que solo viven en
  // este aparato y bajar las que ya están en Supabase.
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const [syncError, setSyncError] = useState("");
  // Citas marcadas para subir: por defecto todas menos las
  // canceladas (esas no vale la pena subirlas). Las canceladas se
  // pueden marcar a mano si de verdad se quieren subir.
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // Subir servicios y doctores que solo viven en este aparato.
  const [catalogSyncing, setCatalogSyncing] = useState(false);
  const [catalogSyncMessage, setCatalogSyncMessage] = useState("");
  const [catalogSyncError, setCatalogSyncError] = useState("");
  // Borrar datos de prueba: solo aparecen los de ejemplo (id de
  // seed) y las citas locales de prueba. Nada se marca solo: el
  // usuario elige uno por uno cuáles borrar. Los datos reales no
  // aparecen aquí: cada dato real se borra desde su propio módulo.
  const [testSelected, setTestSelected] = useState<string[]>([]);
  const [confirmDeleteTest, setConfirmDeleteTest] = useState(false);
  const [deletingTest, setDeletingTest] = useState(false);
  const [deleteTestMessage, setDeleteTestMessage] = useState("");

  useEffect(() => {
    const d = loadStore();
    setData(d);
    setName(d.org.name);
    setLink(d.org.slug);
    setGap(String(d.org.buffer_minutes));
    setBreakStart(d.org.break_start ?? "");
    setBreakEnd(d.org.break_end ?? "");
    setGoogleEmail(d.org.connected_google_email ?? "");
    setAddress(d.org.address ?? "");
    setHoursText(d.org.hours_text ?? "");
    // Al entrar, los datos del negocio y el catálogo de la nube
    // mandan: si en la nube cambió el nombre, el enlace, el descanso
    // o hay servicios/doctores nuevos, se ven aquí sin duplicar.
    if (supabaseConfigured()) {
      fetchCatalog(d.org.id, d.org.excel_webhook_secret)
        .then((catalog) => {
          const merged = mergeCatalogIntoStore(loadStore(), catalog);
          setData(merged);
          setName(merged.org.name);
          setLink(merged.org.slug);
          setGap(String(merged.org.buffer_minutes));
          setBreakStart(merged.org.break_start ?? "");
          setBreakEnd(merged.org.break_end ?? "");
          setGoogleEmail(merged.org.connected_google_email ?? "");
          setAddress(merged.org.address ?? "");
          setHoursText(merged.org.hours_text ?? "");
        })
        .catch(() => {
          // Sin conexión a la nube se sigue con lo del aparato.
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Las citas marcadas siguen a la lista de locales: las nuevas que
  // llegan se marcan solas (menos las canceladas) y las que ya
  // subieron dejan de aparecer. Así el usuario nunca sube una
  // cancelada sin querer.
  const localApptIds = data ? localOnlyAppointments(data).map((a) => a.id).join(",") : "";
  useEffect(() => {
    if (!data) return;
    setSelectedIds((prev) => {
      const current = localOnlyAppointments(data);
      const kept = prev.filter((id) => current.some((a) => a.id === id));
      const added = current
        .filter((a) => a.status !== "cancelled" && !kept.includes(a.id))
        .map((a) => a.id);
      if (kept.length === prev.length && added.length === 0) return prev;
      return [...kept, ...added];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localApptIds]);

  if (!data) return <p className="text-slate-500">Cargando…</p>;

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  // La tarjeta de ejemplo solo cuenta datos de ejemplo (id de
  // seed): los reales nunca se cuentan aquí ni se borran con ese
  // botón.
  const demoCounts = {
    citas: data.appointments.filter((a) =>
      DEMO_SEED_APPOINTMENT_IDS.includes(a.id)
    ).length,
    clientes: data.contacts.filter((c) =>
      DEMO_SEED_CONTACT_IDS.includes(c.id)
    ).length,
    servicios: data.services.filter((s) =>
      DEMO_SEED_SERVICE_IDS.includes(s.id)
    ).length,
    doctores: (data.doctors ?? []).filter((d) =>
      DEMO_SEED_DOCTOR_IDS.includes(d.id)
    ).length,
    promotores: (data.promoters ?? []).filter((p) =>
      DEMO_SEED_PROMOTER_IDS.includes(p.id)
    ).length,
  };
  const hasDemoData =
    demoCounts.citas +
      demoCounts.clientes +
      demoCounts.servicios +
      demoCounts.doctores +
      demoCounts.promotores >
    0;
  // Selector de datos de prueba, agrupado por tipo.
  const testItems = listTestItems(data);
  const testKey = (kind: TestItemKind, id: string) => `${kind}:${id}`;
  const selectedTestItems = testItems.filter((t) =>
    testSelected.includes(testKey(t.kind, t.id))
  );
  const localAppts = localOnlyAppointments(data);
  // Servicios y doctores que solo viven en este aparato (sin id de
  // la nube): son los que faltan por subir para que el link los vea.
  const localServices = data.services.filter((s) => !isCloudId(s.id));
  const localDoctors = (data.doctors ?? []).filter((d) => !isCloudId(d.id));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setMessage("");
    const cleanName = name.trim();
    const cleanLink = link.trim().toLowerCase();
    const gapMinutes = Math.max(0, Math.min(120, Number(gap) || 0));
    const cleanEmail = googleEmail.trim();
    if (!cleanName) {
      setError("Escribe el nombre de tu negocio.");
      return;
    }
    if (!LINK_RE.test(cleanLink)) {
      setError(
        "El enlace solo puede tener letras minúsculas, números y guiones. Ejemplo: clinica-dentiplus"
      );
      return;
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError("Ese correo de Google Calendar no se ve válido. Revísalo.");
      return;
    }
    // Tiempo de descanso: si se pone uno, hay que poner los dos y que
    // la salida sea después de la entrada. Vacío = sin descanso.
    const cleanBreakStart = breakStart.trim();
    const cleanBreakEnd = breakEnd.trim();
    if ((cleanBreakStart && !cleanBreakEnd) || (!cleanBreakStart && cleanBreakEnd)) {
      setError("Para el tiempo de descanso pon la hora de inicio y la de fin, o deja las dos vacías.");
      return;
    }
    if (cleanBreakStart && cleanBreakEnd && cleanBreakEnd <= cleanBreakStart) {
      setError("En el tiempo de descanso, la hora de fin debe ser después de la de inicio.");
      return;
    }

    // 1) Se guarda aquí mismo para que se vea de inmediato.
    const next: StoreData = {
      ...data,
      org: {
        ...data.org,
        name: cleanName,
        slug: cleanLink,
        buffer_minutes: gapMinutes,
        break_start: cleanBreakStart || null,
        break_end: cleanBreakEnd || null,
        connected_google_email: cleanEmail || null,
        address: address.trim() || null,
        hours_text: hoursText.trim() || null,
      },
    };
    saveStore(next);
    setData(next);
    setGap(String(gapMinutes));

    // 2) Se guarda también en la nube, por la ruta del servidor (con
    // el secreto del negocio, como las citas): así no depende de las
    // reglas del navegador y el link usa los mismos datos.
    if (!supabaseConfigured()) {
      setMessage("Listo, ya se guardaron los datos de tu negocio.");
      return;
    }
    setSaving(true);
    try {
      const result = await saveOrgToCloud(next, {
        name: cleanName,
        slug: cleanLink,
        buffer_minutes: gapMinutes,
        break_start: cleanBreakStart || null,
        break_end: cleanBreakEnd || null,
        connected_google_email: cleanEmail || null,
        address: address.trim() || null,
        hours_text: hoursText.trim() || null,
      });
      if (!result.ok) {
        if (String(result.message).includes("ya lo usa otro negocio")) {
          setError(
            "Ese enlace ya lo usa otro negocio, prueba con otro. Los demás datos sí quedaron guardados aquí."
          );
        } else {
          setError(
            "Se guardó aquí, pero no se pudo guardar en la nube. Revisa tu conexión e inténtalo de nuevo."
          );
        }
        return;
      }
      setMessage(result.message || "Listo, ya se guardaron los datos de tu negocio.");
    } catch {
      setError(
        "Se guardó aquí, pero no se pudo guardar en la nube. Revisa tu conexión e inténtalo de nuevo."
      );
    } finally {
      setSaving(false);
    }
  };

  // Sube a la nube solo las citas marcadas en la lista. No borra
  // nada local: solo les pone su id de la nube para que al confirmarlas
  // ya lleguen a Google Calendar y a WhatsApp. Las que no se marcan
  // se quedan en este aparato.
  const uploadToCloud = async () => {
    if (!data) return;
    setSyncing(true);
    setSyncMessage("");
    setSyncError("");
    if (selectedIds.length === 0) {
      setSyncError("Marca al menos una cita en la lista para subirla.");
      setSyncing(false);
      return;
    }
    try {
      const result = await uploadSelectedAppointments(data, selectedIds);
      let next = data;
      if (result.mapping.length > 0) {
        next = applyCloudIds(data, result.mapping);
        setData(next);
      }
      const parts = [`${result.uploaded} citas subidas a la nube.`];
      if (result.skipped > 0) parts.push(`${result.skipped} ya estaban en la nube.`);
      if (result.errors.length > 0) parts.push(`${result.errors.length} no se pudieron subir.`);
      setSyncMessage(parts.join(" "));
      if (result.errors.length > 0) setSyncError(result.errors.slice(0, 3).join(" "));
    } catch (e) {
      setSyncError(`No se pudo subir: ${String(e)}. Revisa tu conexión e inténtalo de nuevo.`);
    } finally {
      setSyncing(false);
    }
  };

  // Baja las citas de la nube y las mezcla con las de este aparato.
  const downloadFromCloud = async () => {
    if (!data) return;
    setSyncing(true);
    setSyncMessage("");
    setSyncError("");
    try {
      const cloud = await fetchCloudAppointments(data.org.id, data.org.excel_webhook_secret);
      const before = data.appointments.length;
      const next = mergeCloudIntoStore(data, cloud);
      setData(next);
      const added = next.appointments.length - before;
      setSyncMessage(
        added > 0
          ? `Listo: llegaron ${added} citas de la nube.`
          : "Ya estabas al día: no llegó ninguna cita nueva de la nube."
      );
    } catch (e) {
      setSyncError(`No se pudo bajar: ${String(e)}. Revisa tu conexión e inténtalo de nuevo.`);
    } finally {
      setSyncing(false);
    }
  };

  // Sube a la nube los servicios y doctores que solo viven en este
  // aparato (los que todavía no tienen id de la nube). No borra nada:
  // si en la nube ya existe uno con el mismo nombre, se actualiza en
  // vez de duplicarse, y aquí se le pone su id de la nube.
  const uploadCatalog = async () => {
    if (!data) return;
    setCatalogSyncing(true);
    setCatalogSyncMessage("");
    setCatalogSyncError("");
    try {
      const result = await uploadCatalogToCloud(data);
      const next = applyCatalogIds(data, result);
      if (next !== data) setData(next);
      const serviceCount = result.services.created + result.services.updated;
      const doctorCount = result.doctors.created + result.doctors.updated;
      const parts = [];
      if (serviceCount > 0) parts.push(`${serviceCount} servicios`);
      if (doctorCount > 0) parts.push(`${doctorCount} doctores`);
      if (parts.length === 0) {
        setCatalogSyncMessage("Ya estabas al día: no había nada que subir.");
      } else {
        setCatalogSyncMessage(`Listo: se subieron ${parts.join(" y ")} a la nube.`);
      }
      const errors = [...result.services.errors, ...result.doctors.errors];
      if (errors.length > 0) setCatalogSyncError(errors.slice(0, 3).join(" "));
    } catch (e) {
      setCatalogSyncError(`No se pudo subir: ${String(e)}. Revisa tu conexión e inténtalo de nuevo.`);
    } finally {
      setCatalogSyncing(false);
    }
  };

  /** Borra solo los datos de prueba marcados en el selector: los
   *  de ejemplo (id de seed) y las citas locales de prueba. Los
   *  datos reales nunca llegan aquí: no aparecen en la lista. En
   *  la nube solo se borran filas de ejemplo con id UUID (las de
   *  ejemplo con id de texto nunca viven ahí: esas tablas usan
   *  UUID); las citas locales de prueba no existen en la nube. */
  const deleteTestSelected = async () => {
    if (selectedTestItems.length === 0) return;
    setDeletingTest(true);
    setDeleteTestMessage("");
    const summary = summarizeTestItems(selectedTestItems);
    // 1) Se borra aquí mismo, solo lo marcado.
    const next = deleteTestItems(
      data,
      selectedTestItems.map((t) => ({ kind: t.kind, id: t.id }))
    );
    setData(next);
    setTestSelected([]);
    setConfirmDeleteTest(false);
    // 2) Se borra también en la nube, cuando hay sesión.
    if (!supabaseConfigured()) {
      setDeleteTestMessage(`Listo: se borraron ${summary}.`);
      setDeletingTest(false);
      return;
    }
    try {
      const client = supabaseBrowser();
      if (!client) {
        setDeleteTestMessage(`Listo: se borraron ${summary}.`);
        setDeletingTest(false);
        return;
      }
      const orgId = data.org.id;
      const byTable: [string, string[]][] = [
        ["appointments", selectedTestItems.filter((t) => t.kind === "appointments").map((t) => t.id)],
        ["contacts", selectedTestItems.filter((t) => t.kind === "contacts").map((t) => t.id)],
        ["services", selectedTestItems.filter((t) => t.kind === "services").map((t) => t.id)],
        ["doctors", selectedTestItems.filter((t) => t.kind === "doctors").map((t) => t.id)],
        ["promoters", selectedTestItems.filter((t) => t.kind === "promoters").map((t) => t.id)],
      ];
      for (const [table, ids] of byTable) {
        const uuids = ids.filter((id) => isUuidId(id));
        if (uuids.length === 0) continue;
        const { error: deleteError } = await client
          .from(table)
          .delete()
          .eq("organization_id", orgId)
          .in("id", uuids);
        if (deleteError) {
          setDeleteTestMessage(
            "Se borró aquí, pero algo no se pudo borrar en la nube. Inténtalo de nuevo en un momento."
          );
          setDeletingTest(false);
          return;
        }
      }
      setDeleteTestMessage(`Listo: se borraron ${summary}.`);
    } catch {
      setDeleteTestMessage(
        "Se borró aquí, pero algo no se pudo borrar en la nube. Inténtalo de nuevo en un momento."
      );
    } finally {
      setDeletingTest(false);
    }
  };

  /** Borra los datos de ejemplo, SOLO los de ejemplo, por id de
   *  seed: aquí mismo con la limpieza que distingue ejemplo de
   *  real, y en la nube solo las filas con id de ejemplo (los
   *  doctores de ejemplo tienen id UUID; los demás ids de ejemplo
   *  son texto y nunca viven en la nube). Los servicios, citas,
   *  doctores y clientes reales —como las 5 promos y Dr. denti—
   *  nunca se tocan. No se vuelve a sembrar nada después. */
  const clearDemo = async () => {
    setClearing(true);
    setClearMessage("");
    setError("");
    // 1) Se borra aquí mismo, solo lo de ejemplo.
    const next = { ...cleanDemoSeedData(data), demoCleared: true };
    saveStore(next);
    setData(next);
    setConfirmClear(false);

    // 2) Se borra también en la nube, cuando hay sesión.
    if (!supabaseConfigured()) {
      setClearMessage(
        "Ya quedó limpio. Tu agenda está lista para tus datos reales."
      );
      setClearing(false);
      return;
    }
    try {
      const client = supabaseBrowser();
      if (!client) {
        setClearMessage(
          "Ya quedó limpio. Tu agenda está lista para tus datos reales."
        );
        return;
      }
      const orgId = data.org.id;
      const deletes: [string, string[]][] = [
        ["appointments", DEMO_SEED_APPOINTMENT_IDS],
        ["contacts", DEMO_SEED_CONTACT_IDS],
        ["services", DEMO_SEED_SERVICE_IDS],
        ["doctors", DEMO_SEED_DOCTOR_IDS],
        ["promoters", DEMO_SEED_PROMOTER_IDS],
      ];
      for (const [table, ids] of deletes) {
        // Solo los ids UUID pueden existir en la nube; un id de
        // texto en el filtro rompería la consulta.
        const uuids = ids.filter((id) => isUuidId(id));
        if (uuids.length === 0) continue;
        const { error: deleteError } = await client
          .from(table)
          .delete()
          .eq("organization_id", orgId)
          .in("id", uuids);
        if (deleteError) {
          setClearMessage(
            "Se borró aquí, pero algo no se pudo borrar en la nube. Inténtalo de nuevo en un momento."
          );
          return;
        }
      }
      setClearMessage(
        "Ya quedó limpio. Tu agenda está lista para tus datos reales."
      );
    } catch {
      setClearMessage(
        "Se borró aquí, pero algo no se pudo borrar en la nube. Inténtalo de nuevo en un momento."
      );
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Ajustes</h1>
        <p className="text-sm text-slate-500">
          Cambia los datos de tu negocio y, cuando estés listo, borra los
          datos de ejemplo para empezar limpio.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Datos de tu negocio</CardTitle>
        </CardHeader>
        <CardContent>
          {error && (
            <p className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">
              {error}
            </p>
          )}
          {message && (
            <p className="mb-4 rounded-lg bg-green-50 p-3 text-sm text-green-800">
              {message}
            </p>
          )}
          <form onSubmit={save} className="space-y-4">
            <div>
              <label className="text-sm font-medium">Nombre del negocio *</label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ejemplo: Clínica Dental Sonrisa"
                required
              />
            </div>
            <div>
              <label className="text-sm font-medium">
                Enlace de tu negocio *
              </label>
              <Input
                value={link}
                onChange={(e) =>
                  setLink(
                    e.target.value
                      .toLowerCase()
                      .replace(/[^a-z0-9-]/g, "")
                  )
                }
                placeholder="Ejemplo: clinica-dentiplus"
                required
              />
              <p className="mt-1 text-xs text-slate-500">
                Así sale en tu link de reserva, solo letras y guiones.
              </p>
              <button
                type="button"
                className="mt-1 text-xs font-medium text-brand-700 hover:underline"
                onClick={() => setLink(slugify(name))}
              >
                Usar el nombre para el enlace
              </button>
              {origin && link && (
                <p className="mt-2 rounded-lg bg-brand-50 p-2 text-sm text-brand-700">
                  Tu link de reserva:{" "}
                  <code>
                    {origin}/reserva/{link}
                  </code>
                </p>
              )}
            </div>
            <div>
              <label className="text-sm font-medium">Dirección de la clínica</label>
              <Input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Ejemplo: Plaza Pepys, Calz. Independencia y Blvd. López Mateos, 2do piso, Local 5, Mexicali"
              />
              <p className="mt-1 text-xs text-slate-500">
                Así sale en el link de reserva y en la tarjeta de la cita.
              </p>
            </div>
            <div>
              <label className="text-sm font-medium">Horario de atención</label>
              <Input
                value={hoursText}
                onChange={(e) => setHoursText(e.target.value)}
                placeholder="Ejemplo: Lunes a Sábado 9:00 am a 6:00 pm"
              />
              <p className="mt-1 text-xs text-slate-500">
                Así sale en el link de reserva, junto a la dirección.
              </p>
            </div>
            <div>
              <label className="text-sm font-medium">
                Tiempo entre citas *
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="number"
                  min="0"
                  max="120"
                  value={gap}
                  onChange={(e) => setGap(e.target.value)}
                  className="w-24"
                  required
                />
                <span className="text-sm text-slate-600">minutos</span>
                {[5, 10, 15, 30].map((m) => (
                  <Button
                    key={m}
                    type="button"
                    size="sm"
                    variant={Number(gap) === m ? "default" : "outline"}
                    onClick={() => setGap(String(m))}
                  >
                    {m} min
                  </Button>
                ))}
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Minutos libres entre una cita y otra, para que no se empalmen.
              </p>
            </div>
            <div>
              <label className="text-sm font-medium">
                Tiempo de descanso
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="time"
                  value={breakStart}
                  onChange={(e) => setBreakStart(e.target.value)}
                  className="w-32"
                />
                <span className="text-sm text-slate-600">a</span>
                <Input
                  type="time"
                  value={breakEnd}
                  onChange={(e) => setBreakEnd(e.target.value)}
                  className="w-32"
                />
                {(breakStart || breakEnd) && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setBreakStart("");
                      setBreakEnd("");
                    }}
                  >
                    Quitar descanso
                  </Button>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-500">
                La hora de comida de la clínica. En ese tiempo no se muestran
                ni se permiten citas. Déjalo vacío si no hay descanso.
              </p>
            </div>
            <div>
              <label className="text-sm font-medium">
                Correo de Google Calendar
              </label>
              <Input
                type="email"
                value={googleEmail}
                onChange={(e) => setGoogleEmail(e.target.value)}
                placeholder="Ejemplo: agenda.tunegocio@gmail.com"
              />
              <p className="mt-1 text-xs text-slate-500">
                El correo de la cuenta de Google que se usa solo para las
                citas. Puedes dejarlo vacío por ahora.
              </p>
            </div>
            <Button type="submit" disabled={saving}>
              {saving ? "Guardando…" : "Guardar cambios"}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Sincronizar con la nube</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {syncMessage && (
            <p className="rounded-lg bg-green-50 p-3 text-sm text-green-800">
              {syncMessage}
            </p>
          )}
          {syncError && (
            <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
              {syncError}
            </p>
          )}
          <p className="text-sm text-slate-600">
            Solo las citas que están en la nube llegan a Google Calendar y
            reciben la confirmación por WhatsApp. Ahora mismo tienes{" "}
            <strong>{localAppts.length} citas</strong> que solo viven en
            este aparato. Marca las que quieras subir y deja fuera las
            que ya no van.
          </p>
          {localAppts.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={syncing}
                  onClick={() =>
                    setSelectedIds(
                      localAppts
                        .filter((a) => a.status !== "cancelled")
                        .map((a) => a.id)
                    )
                  }
                >
                  Seleccionar todas
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={syncing}
                  onClick={() => setSelectedIds([])}
                >
                  Quitar selección
                </Button>
                <span className="self-center text-xs text-slate-500">
                  {selectedIds.length} de {localAppts.length} marcadas
                </span>
              </div>
              <ul className="space-y-2">
                {localAppts.map((a) => {
                  const cancelled = a.status === "cancelled";
                  const checked = selectedIds.includes(a.id);
                  return (
                    <li key={a.id}>
                      <label
                        className={
                          "flex cursor-pointer items-start gap-2 rounded-lg border p-2 text-sm " +
                          (cancelled
                            ? "border-slate-200 bg-slate-50 text-slate-500"
                            : "border-slate-300 bg-white")
                        }
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={syncing}
                          onChange={(e) =>
                            setSelectedIds((prev) =>
                              e.target.checked
                                ? [...prev, a.id]
                                : prev.filter((id) => id !== a.id)
                            )
                          }
                          className="mt-0.5 h-4 w-4 shrink-0"
                        />
                        <span>
                          <span className="font-medium">
                            {contactName(data, a.contact_id)}
                          </span>{" "}
                          · {fmtDate(a.start_time)} · {fmtTime(a.start_time)}–
                          {fmtTime(a.end_time)}
                          <span className="block text-xs text-slate-500">
                            {serviceName(data, a.service_id)} ·{" "}
                            {doctorName(data, a.doctor_id) || "Sin asignar"}{" "}
                            · {STATUS_LABEL[a.status]}
                          </span>
                          {cancelled && (
                            <span className="block text-xs font-medium text-red-700">
                              Cancelada — no vale la pena subirla.
                            </span>
                          )}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={uploadToCloud}
              disabled={syncing || selectedIds.length === 0}
            >
              {syncing
                ? "Sincronizando…"
                : `Subir ${selectedIds.length > 0 ? `${selectedIds.length} ` : ""}citas marcadas a la nube`}
            </Button>
            <Button variant="outline" onClick={downloadFromCloud} disabled={syncing}>
              {syncing ? "Sincronizando…" : "Bajar citas de la nube"}
            </Button>
          </div>
          <p className="text-xs text-slate-500">
            Al subir, solo las citas marcadas quedan también en la nube
            con su mismo estado; nada se borra de este aparato. Al bajar,
            las citas de la nube se agregan a las de aquí, sin duplicar.
          </p>

          <div className="border-t border-slate-200 pt-3">
            {catalogSyncMessage && (
              <p className="mb-2 rounded-lg bg-green-50 p-3 text-sm text-green-800">
                {catalogSyncMessage}
              </p>
            )}
            {catalogSyncError && (
              <p className="mb-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
                {catalogSyncError}
              </p>
            )}
            <p className="text-sm text-slate-600">
              Los servicios y doctores también se guardan solos en la
              nube cuando los agregas o editas. Si alguno solo vive en
              este aparato, súbelo aquí:{" "}
              <strong>
                {localServices.length} servicios y {localDoctors.length}{" "}
                doctores
              </strong>{" "}
              por subir.
            </p>
            <Button
              className="mt-2"
              variant="outline"
              onClick={uploadCatalog}
              disabled={
                catalogSyncing ||
                localServices.length + localDoctors.length === 0
              }
            >
              {catalogSyncing
                ? "Sincronizando…"
                : "Subir servicios y doctores a la nube"}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Datos de ejemplo</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {clearMessage && (
            <p className="rounded-lg bg-green-50 p-3 text-sm text-green-800">
              {clearMessage}
            </p>
          )}
          {hasDemoData ? (
            <>
              <p className="text-sm text-slate-600">
                Ahora mismo tu agenda tiene los datos de ejemplo con los que
                se probó la app: {demoCounts.citas} citas,{" "}
                {demoCounts.clientes} clientes, {demoCounts.servicios}{" "}
                servicios, {demoCounts.doctores} doctores y{" "}
                {demoCounts.promotores} promotores.
              </p>
              {!confirmClear ? (
                <Button
                  variant="danger"
                  onClick={() => setConfirmClear(true)}
                  disabled={clearing}
                >
                  Borrar los datos de ejemplo
                </Button>
              ) : (
                <div className="rounded-lg border-2 border-red-200 bg-red-50 p-3">
                  <p className="text-sm font-medium text-red-800">
                    ¿Seguro que quieres borrarlos?
                  </p>
                  <p className="mt-1 text-sm text-red-700">
                    Esto borra solo las citas, los clientes, los servicios,
                    los doctores y los promotores de ejemplo, aquí y en la
                    nube. Tus datos reales no se tocan. Tu negocio y tu
                    cuenta no se borran. Esta acción no se puede deshacer.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <Button
                      variant="danger"
                      onClick={clearDemo}
                      disabled={clearing}
                    >
                      {clearing ? "Borrando…" : "Sí, borrar solo los de ejemplo"}
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => setConfirmClear(false)}
                      disabled={clearing}
                    >
                      Cancelar
                    </Button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <p className="text-sm text-slate-600">
              Ya no tienes datos de ejemplo. Tu agenda está limpia y lista
              para tus datos reales. Puedes agregar servicios en{" "}
              <Link
                href="/dashboard/servicios"
                className="font-medium text-brand-700 hover:underline"
              >
                Servicios
              </Link>{" "}
              y citas en{" "}
              <Link
                href="/dashboard/nueva"
                className="font-medium text-brand-700 hover:underline"
              >
                Nueva cita
              </Link>
              .
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Borrar datos de prueba</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-slate-600">
            Elige qué datos de prueba borrar: solo aparecen los de
            ejemplo, con el distintivo “Ejemplo”, y las citas de
            prueba que solo viven en este aparato, con el distintivo
            “Prueba” (por ejemplo tarjetas como “Salvador prueba”).
            Tus datos reales no salen aquí: cada dato real se borra
            desde su propio módulo (Agenda, Servicios, Doctores o
            Clientes).
          </p>
          {deleteTestMessage && (
            <p className="rounded-lg bg-green-50 p-3 text-sm text-green-800">
              {deleteTestMessage}
            </p>
          )}
          {testItems.length === 0 ? (
            <p className="text-sm text-slate-600">
              No hay datos de prueba para borrar.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={deletingTest}
                  onClick={() =>
                    setTestSelected(testItems.map((t) => testKey(t.kind, t.id)))
                  }
                >
                  Seleccionar todas
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={deletingTest}
                  onClick={() => setTestSelected([])}
                >
                  Quitar selección
                </Button>
                <span className="self-center text-xs text-slate-500">
                  {testSelected.length} de {testItems.length} marcadas
                </span>
              </div>
              {TEST_GROUP_TITLES.map(({ kind, title }) => {
                const group = testItems.filter((t) => t.kind === kind);
                if (group.length === 0) return null;
                return (
                  <div key={kind} className="space-y-2">
                    <p className="text-sm font-medium">{title}</p>
                    <ul className="space-y-2">
                      {group.map((t) => {
                        const key = testKey(t.kind, t.id);
                        const checked = testSelected.includes(key);
                        return (
                          <li key={key}>
                            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={deletingTest}
                                onChange={(e) => {
                                  setDeleteTestMessage("");
                                  setTestSelected((prev) =>
                                    e.target.checked
                                      ? [...prev, key]
                                      : prev.filter((id) => id !== key)
                                  );
                                }}
                                className="mt-0.5 h-4 w-4 shrink-0"
                              />
                              <span className="min-w-0 flex-1">
                                <span className="font-medium">{t.label}</span>{" "}
                                <span className="text-slate-500">
                                  · {t.detail}
                                </span>
                              </span>
                              <span
                                className={
                                  "shrink-0 rounded-full px-2 py-0.5 text-xs font-medium " +
                                  (t.badge === "Ejemplo"
                                    ? "bg-amber-100 text-amber-800"
                                    : "bg-sky-100 text-sky-800")
                                }
                              >
                                {t.badge}
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
              {!confirmDeleteTest ? (
                <Button
                  variant="danger"
                  onClick={() => setConfirmDeleteTest(true)}
                  disabled={testSelected.length === 0 || deletingTest}
                >
                  {testSelected.length > 0
                    ? `Borrar ${testSelected.length} ${
                        testSelected.length === 1
                          ? "dato marcado"
                          : "datos marcados"
                      }`
                    : "Borrar los marcados"}
                </Button>
              ) : (
                <div className="rounded-lg border-2 border-red-200 bg-red-50 p-3">
                  <p className="text-sm font-medium text-red-800">
                    ¿Seguro que quieres borrar{" "}
                    {summarizeTestItems(selectedTestItems)}?
                  </p>
                  <p className="mt-1 text-sm text-red-700">
                    Se borran de este aparato y, si son de ejemplo,
                    también de la nube. Tus datos reales no se tocan
                    y esto no se puede deshacer.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <Button
                      variant="danger"
                      onClick={deleteTestSelected}
                      disabled={deletingTest}
                    >
                      {deletingTest ? "Borrando…" : "Sí, borrarlos"}
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => setConfirmDeleteTest(false)}
                      disabled={deletingTest}
                    >
                      Cancelar
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
