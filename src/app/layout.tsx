import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Blob Video DL",
  description: "Descarga vídeos servidos vía blob:/MediaSource pegando el enlace de la página.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
