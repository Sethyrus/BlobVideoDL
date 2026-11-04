import type { Metadata } from "next";
import "./globals.css";
import { SettingsProvider } from "@/context/settings-context";
import { DownloadsProvider } from "@/context/downloads-context";
import { AnalyzeProvider } from "@/context/analyze-context";

export const metadata: Metadata = {
  title: "Blob Video DL",
  description: "Descarga vídeos servidos vía blob:/MediaSource pegando el enlace de la página.",
};

// One screen, three long-lived providers: nothing the user has typed, searched or started is
// owned by a page component, so nothing is lost when a dialog opens or a view re-renders.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body>
        <SettingsProvider>
          <DownloadsProvider>
            <AnalyzeProvider>{children}</AnalyzeProvider>
          </DownloadsProvider>
        </SettingsProvider>
      </body>
    </html>
  );
}
