import type { Metadata } from "next";
import "./globals.css";
import { DownloadsProvider } from "@/context/downloads-context";
import { Sidebar } from "@/components/layout/Sidebar";

export const metadata: Metadata = {
  title: "Blob Video DL",
  description: "Descarga vídeos servidos vía blob:/MediaSource pegando el enlace de la página.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body>
        <DownloadsProvider>
          <div className="app-shell">
            <Sidebar />
            <div className="app-shell__content">{children}</div>
          </div>
        </DownloadsProvider>
      </body>
    </html>
  );
}
