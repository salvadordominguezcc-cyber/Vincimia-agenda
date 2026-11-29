// Metadata Open Graph del link público de reserva.
// La página es client component (no puede exportar metadata), así que
// la metadata vive en este layout del segmento. Solo afecta a
// /reserva/[slug]: el metadata global de Vincimia Agenda no se toca.
// og:image es el banner 1200x630 de Dr. Denti (public/dentiplus-og.jpg).

import type { Metadata } from "next";

const OG_IMAGE = "https://vincimia-agenda.pages.dev/dentiplus-og.jpg";

export async function generateMetadata({
  params,
}: {
  params: { slug: string };
}): Promise<Metadata> {
  const url = `https://vincimia-agenda.pages.dev/reserva/${params.slug}`;
  return {
    title: "Dentiplus Mexicali — Reserva tu cita",
    description: "Agenda tu valoración gratis en Dentiplus Mexicali.",
    openGraph: {
      title: "Dentiplus Mexicali — Reserva tu cita",
      description: "Agenda tu valoración gratis en Dentiplus Mexicali.",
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
      title: "Dentiplus Mexicali — Reserva tu cita",
      description: "Agenda tu valoración gratis en Dentiplus Mexicali.",
      images: [OG_IMAGE],
    },
  };
}

export default function ReservaLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
