"use client";

import { useAnalyze } from "@/context/analyze-context";
import { useDownloads } from "@/context/downloads-context";
import { AppHeader } from "@/components/layout/AppHeader";
import { UpdateBanner } from "@/components/update/UpdateBanner";
import { EmptyState } from "@/components/layout/EmptyState";
import { AnalyzePanel } from "@/components/analyze/AnalyzePanel";
import { DownloadsList } from "@/components/downloads/DownloadsList";
import styles from "./page.module.css";

/** The whole app is this one screen: search on top, results and downloads below. */
export default function Home() {
  const { phase } = useAnalyze();
  const { downloads } = useDownloads();

  return (
    <div className={styles.app}>
      <AppHeader />
      <UpdateBanner />
      <main className={styles.main}>
        <div className={styles.column}>
          <AnalyzePanel />
          <DownloadsList />
          {phase.kind === "idle" && downloads.length === 0 && <EmptyState />}
        </div>
      </main>
    </div>
  );
}
