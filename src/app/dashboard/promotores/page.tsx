// Promotores — links personalizados de reserva por promotora.
// Cada promotora tiene su propio link: la paciente reserva desde
// ahí y la cita queda marcada con su nombre ([Promotora: X]).
// Aquí SOLO se guardan nombres y links: no hay comisiones, ni
// registro de promotoras, ni estadísticas. Los links viven solo
// en el aparato (localStorage, como el resto del panel).

"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  PROMOTER_SLUG_RE,
  loadStore,
  promoterLinkUrl,
  saveStore,
  slugifyPromoterName,
  type StoreData,
} from "@/lib/store";

const ORIGIN_FALLBACK = "https://vincimia-agenda.pages.dev";

export default function PromotoresPage() {
  const [data, setData] = useState<StoreData | null>(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  useEffect(() => {
    setData(loadStore());
  }, []);

  if (!data) return <p className="text-slate-500">Cargando…</p>;

  const origin =
    typeof window !== "undefined" ? window.location.origin : ORIGIN_FALLBACK;
  const promoters = data.linkPromoters ?? [];

  const update = (next: StoreData) => {
    saveStore(next);
    setData(next);
  };

  const linkOf = (s: string) => promoterLinkUrl(s, data.org.slug, origin);

  const copy = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 2000);
    } catch {
      setError("No se pudo copiar. Copia el link a mano.");
    }
  };

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    setMessage("");
    setError("");
    const displayName = name.trim();
    const finalSlug = slug.trim();
    if (!displayName) {
      setError("Escribe el nombre de la promotora.");
      return;
    }
    if (!PROMOTER_SLUG_RE.test(finalSlug)) {
      setError(
        "El nombre del link solo acepta letras, espacios y guiones, máximo 40 caracteres, y debe empezar con una letra."
      );
      return;
    }
    if (
      promoters.some((p) => p.slug.toLowerCase() === finalSlug.toLowerCase())
    ) {
      setError(`Ya existe una promotora con el link "${finalSlug}". Usa otro nombre de link.`);
      return;
    }
    const next: StoreData = {
      ...data,
      linkPromoters: [
        ...promoters,
        {
          id: `lp-${Date.now()}`,
          name: displayName,
          slug: finalSlug,
          created_at: new Date().toISOString(),
        },
      ],
    };
    update(next);
    setMessage(`Listo, ${displayName} ya tiene su link.`);
    setName("");
    setSlug("");
    setSlugTouched(false);
  };

  const remove = (id: string) => {
    setConfirmRemoveId(null);
    const target = promoters.find((p) => p.id === id);
    update({
      ...data,
      linkPromoters: promoters.filter((p) => p.id !== id),
    });
    setMessage("");
    setError("");
    if (target) setMessage(`${target.name} se quitó de la lista. Las citas que ya trajo no se borran.`);
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Promotores</h1>
        <p className="text-sm text-slate-500">
          Cada promotora tiene su propio link de reserva. La paciente
          reserva desde ahí y la cita queda marcada con su nombre.
          Aquí solo se guardan nombres y links: no hay comisiones ni
          estadísticas.
        </p>
        <p className="mt-1 text-sm text-slate-500">
          Los links ?promotora=liz (Dra. Liz) y ?promotora=yessenia
          (Yessenia) ya se compartieron: no cambies esos slugs, o los
          links que ya circulan dejarían de marcar a la promotora.
        </p>
      </div>

      {message && (
        <p className="rounded-lg bg-green-50 p-3 text-sm text-green-800">{message}</p>
      )}
      {error && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {promoters.map((p) => (
          <Card key={p.id}>
            <CardContent className="space-y-2 py-4">
              <p className="font-semibold">{p.name}</p>
              <p className="break-all rounded-lg bg-brand-50 p-2 font-mono text-xs text-brand-700">
                {linkOf(p.slug)}
              </p>
              {confirmRemoveId === p.id ? (
                <span className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-2 text-xs text-amber-900">
                  ¿Quitar a {p.name}? Su link dejará de estar aquí, pero
                  las citas que ya trajo no se borran.
                  <Button size="sm" variant="danger" onClick={() => remove(p.id)}>
                    Sí, quitar
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setConfirmRemoveId(null)}
                  >
                    Cancelar
                  </Button>
                </span>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void copy(p.id, linkOf(p.slug))}>
                    {copiedId === p.id ? "¡Copiado!" : "Copiar link"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setConfirmRemoveId(p.id)}
                  >
                    Quitar
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        ))}
        {promoters.length === 0 && (
          <p className="text-sm text-slate-500">
            No hay promotoras todavía. Agrega la primera abajo.
          </p>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Agregar promotora</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={add} className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-slate-600">
                Nombre a mostrar
              </span>
              <Input
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (!slugTouched) setSlug(slugifyPromoterName(e.target.value));
                }}
                placeholder="Dra. Liz"
                className="w-56"
                required
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-slate-600">
                Nombre del link
              </span>
              <Input
                value={slug}
                onChange={(e) => {
                  setSlug(e.target.value);
                  setSlugTouched(true);
                }}
                placeholder="liz"
                className="w-56"
                required
              />
            </label>
            <Button type="submit">Agregar</Button>
          </form>
          {slug.trim() && (
            <p className="mt-3 break-all text-sm text-slate-600">
              Su link quedará así:{" "}
              <code className="rounded bg-slate-100 px-1">{linkOf(slug.trim())}</code>
            </p>
          )}
          <p className="mt-1 text-xs text-slate-500">
            El nombre del link se llena solo con el nombre (en
            minúsculas, sin acentos); puedes cambiarlo antes de
            agregar. Solo acepta letras, espacios y guiones.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
