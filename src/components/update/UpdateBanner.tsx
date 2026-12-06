"use client";

import { useEffect, useState } from "react";
import { getSetting, setSetting } from "@/lib/settings";
import { isNewerVersion, pickUpdateAsset, type UpdateInfo } from "@/lib/version";
import { Button } from "@/components/shared/Button";
import { Icon } from "@/components/shared/Icon";
import styles from "./UpdateBanner.module.css";

type AvailableUpdate = {
  info: UpdateInfo;
  /** Direct asset for this platform; null when the release only has the page. */
  assetUrl: string | null;
};

/**
 * Desktop-only notice: asks the main process for the latest GitHub Release and, if it
 * is newer than the running version, offers the matching download. It never installs
 * anything by itself — macOS would need a Developer ID signature for that.
 */
export function UpdateBanner() {
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api) return;
    let cancelled = false;

    void (async () => {
      const info = await api.checkForUpdate();
      if (cancelled || !info || !isNewerVersion(info.latestVersion, info.currentVersion)) return;

      // Dismissing is per version: a newer release asks again.
      const dismissed = await getSetting<string>("updateDismissedVersion", "");
      if (cancelled || dismissed === info.latestVersion) return;

      const asset = pickUpdateAsset(info.platform, info.arch, info.assets);
      if (!asset && !info.releaseUrl) return;
      setUpdate({ info, assetUrl: asset?.url ?? null });
    })().catch(() => {
      // Offline or a GitHub API error: a failed update check is not worth a message.
    });

    return () => {
      cancelled = true;
    };
  }, []);

  if (!update) return null;
  const { info, assetUrl } = update;

  return (
    <div className={styles.banner}>
      <div className={styles.inner}>
        <Icon name="download" size={15} className={styles.icon} />
        <span className={styles.text} role="status">
          Nueva versión <strong>v{info.latestVersion}</strong> disponible
        </span>
        <span className={styles.spacer} />
        {info.releaseUrl && (
          <Button variant="ghost" size="sm" onClick={() => void window.electronAPI?.openExternal(info.releaseUrl)}>
            Ver release
          </Button>
        )}
        {assetUrl && (
          <Button variant="primary" size="sm" icon="download" onClick={() => void window.electronAPI?.openExternal(assetUrl)}>
            Descargar
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          icon="close"
          aria-label="Descartar aviso de actualización"
          title="No volver a mostrar esta versión"
          onClick={() => {
            void setSetting("updateDismissedVersion", info.latestVersion);
            setUpdate(null);
          }}
        />
      </div>
    </div>
  );
}
