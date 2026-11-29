// Metadata Open Graph de la página de gestión de cita.
// La página es client component (no puede exportar metadata), así que
// la metadata vive en este layout del segmento. Solo afecta a
// /gestionar/[id]: el metadata global de Vincimia Agenda no se toca.
// og:image es la imagen 1200x630 de Dr. Denti anotando citas en el
// escritorio (public/dentiplus-gestion-og.jpg), elegida por Salvador
// 2026-11-29. La de reserva sigue con el avatar (dentiplus-og.jpg).

import type { Metadata } from "next";

const OG_IMAGE = "https://vincimia-agenda.pages.dev/dentiplus-gestion-og.jpg";

export async function generateMetadata({
  params,
}: {
  params: { id: string };
}): Promise<Metadata> {
  const url = `https://vincimia-agenda.pages.dev/gestionar/${params.id}`;
  return {
    title: "Dentiplus Mexicali — Gestiona tu cita",
    description: "Cancela o reagenda tu cita en Dentiplus Mexicali.",
    openGraph: {
      title: "Dentiplus Mexicali — Gestiona tu cita",
      description: "Cancela o reagenda tu cita en Dentiplus Mexicali.",
      url,
      siteName: "Dentiplus Mexicali",
      type: "website",
      images: [
        {
          url: OG_IMAGE,
          width: 1200,
          height: 630,
          alt: "Dentiplus Mexicali — Clínica Dental",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: "Dentiplus Mexicali — Gestiona tu cita",
      description: "Cancela o reagenda tu cita en Dentiplus Mexicali.",
      images: [OG_IMAGE],
    },
  };
}

export default function GestionarLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
