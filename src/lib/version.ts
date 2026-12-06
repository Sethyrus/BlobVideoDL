/** Payload of the `check-for-update` IPC: the latest GitHub Release, as returned by the main process. */
export type UpdateInfo = {
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  assets: Array<{ name: string; url: string }>;
  platform: string;
  arch: string;
};

/**
 * True when `latest` is a newer stable version than `current` ("1.0.1" > "1.0.0").
 * Tags may carry a leading "v"; anything unparseable is treated as "not newer" so a
 * malformed release can never nag the user.
 */
export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** "v1.0.1" / "1.0" / "1.0.0" -> [1,0,1]; prerelease suffixes are ignored. */
function parseVersion(value: string): number[] | null {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/i.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

/** The release asset a user on this platform should download, or null if none fits. */
export function pickUpdateAsset(
  platform: string,
  arch: string,
  assets: Array<{ name: string; url: string }>
): { name: string; url: string } | null {
  const endsWith = (...suffixes: string[]) => {
    const lower = suffixes.map((s) => s.toLowerCase());
    return assets.find((asset) => lower.some((suffix) => asset.name.toLowerCase().endsWith(suffix))) ?? null;
  };

  switch (platform) {
    case "win32":
      return endsWith(".exe");
    case "darwin": {
      // macOS builds are arm64 only, so prefer the disk image whose name carries the
      // running arch, then any dmg/zip in case a release is renamed later.
      const dmgs = assets.filter((a) => a.name.toLowerCase().endsWith(".dmg"));
      const forArch = dmgs.find((a) => a.name.toLowerCase().includes(arch.toLowerCase()));
      return forArch ?? dmgs[0] ?? endsWith(".zip");
    }
    case "linux":
      return endsWith(".appimage") ?? endsWith(".deb");
    default:
      return null;
  }
}
