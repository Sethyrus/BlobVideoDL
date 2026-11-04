"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getSetting, setSetting } from "@/lib/settings";

export const MAX_CONCURRENT_LIMIT = 5;
const DEFAULT_MAX_CONCURRENT_DOWNLOADS = 3;

function clampMaxConcurrent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_CONCURRENT_DOWNLOADS;
  return Math.max(1, Math.min(MAX_CONCURRENT_LIMIT, Math.floor(value)));
}

interface SettingsContextValue {
  isElectron: boolean;
  /** True once persisted settings have been read (avoids flashing defaults). */
  ready: boolean;
  maxConcurrent: number;
  setMaxConcurrent: (value: number) => void;
  /**
   * Folder downloads are saved into. In Electron it is always a real folder: the one the
   * user picked, else the system Downloads folder. `null` only in a plain browser, where
   * the file goes through the browser's own download instead.
   */
  outputDir: string | null;
  /** True when the user picked the folder (as opposed to the system default). */
  hasCustomOutputDir: boolean;
  chooseOutputDir: () => Promise<void>;
  resetOutputDir: () => void;
  browserExecutablePath: string;
  setBrowserExecutablePath: (value: string) => void;
  chooseBrowserExecutable: () => Promise<void>;
  browserIncognito: boolean;
  setBrowserIncognito: (value: boolean) => void;
  browserUserAgent: string;
  setBrowserUserAgent: (value: string) => void;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [isElectron, setIsElectron] = useState(false);
  const [maxConcurrent, setMaxConcurrentState] = useState(DEFAULT_MAX_CONCURRENT_DOWNLOADS);
  const [customDir, setCustomDir] = useState<string | null>(null);
  const [defaultDir, setDefaultDir] = useState<string | null>(null);
  const [browserExecutablePath, setBrowserExecutablePathState] = useState("");
  const [browserIncognito, setBrowserIncognitoState] = useState(false);
  const [browserUserAgent, setBrowserUserAgentState] = useState("");

  useEffect(() => {
    setIsElectron(!!window.electronAPI);
    Promise.all([
      getSetting<string | null>("lastDirectory", null).then(setCustomDir),
      getSetting<number>("maxConcurrentDownloads", DEFAULT_MAX_CONCURRENT_DOWNLOADS).then((v) =>
        setMaxConcurrentState(clampMaxConcurrent(v))
      ),
      getSetting<string>("browserExecutablePath", "").then(setBrowserExecutablePathState),
      getSetting<boolean>("browserIncognito", false).then(setBrowserIncognitoState),
      getSetting<string>("browserUserAgent", "").then(setBrowserUserAgentState),
      window.electronAPI?.getDefaultDownloadDir().then(setDefaultDir).catch(() => {}),
    ]).finally(() => setReady(true));
  }, []);

  const setMaxConcurrent = useCallback((value: number) => {
    const clamped = clampMaxConcurrent(value);
    setMaxConcurrentState(clamped);
    void setSetting("maxConcurrentDownloads", clamped);
  }, []);

  const chooseOutputDir = useCallback(async () => {
    // choose-directory already persists lastDirectory (electron/main.js).
    const dir = await window.electronAPI?.chooseDirectory();
    if (dir) setCustomDir(dir);
  }, []);

  const resetOutputDir = useCallback(() => {
    setCustomDir(null);
    void setSetting("lastDirectory", null);
  }, []);

  const setBrowserExecutablePath = useCallback((value: string) => {
    setBrowserExecutablePathState(value);
    void setSetting("browserExecutablePath", value);
  }, []);

  const chooseBrowserExecutable = useCallback(async () => {
    const file = await window.electronAPI?.chooseFile([
      { name: "Ejecutables", extensions: ["exe", "app"] },
      { name: "Todos los archivos", extensions: ["*"] },
    ]);
    if (file) setBrowserExecutablePath(file);
  }, [setBrowserExecutablePath]);

  const setBrowserIncognito = useCallback((value: boolean) => {
    setBrowserIncognitoState(value);
    void setSetting("browserIncognito", value);
  }, []);

  const setBrowserUserAgent = useCallback((value: string) => {
    setBrowserUserAgentState(value);
    void setSetting("browserUserAgent", value);
  }, []);

  const value = useMemo<SettingsContextValue>(
    () => ({
      isElectron,
      ready,
      maxConcurrent,
      setMaxConcurrent,
      outputDir: customDir ?? (isElectron ? defaultDir : null),
      hasCustomOutputDir: customDir !== null,
      chooseOutputDir,
      resetOutputDir,
      browserExecutablePath,
      setBrowserExecutablePath,
      chooseBrowserExecutable,
      browserIncognito,
      setBrowserIncognito,
      browserUserAgent,
      setBrowserUserAgent,
    }),
    [
      isElectron,
      ready,
      maxConcurrent,
      setMaxConcurrent,
      customDir,
      defaultDir,
      chooseOutputDir,
      resetOutputDir,
      browserExecutablePath,
      setBrowserExecutablePath,
      chooseBrowserExecutable,
      browserIncognito,
      setBrowserIncognito,
      browserUserAgent,
      setBrowserUserAgent,
    ]
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings must be used within a SettingsProvider");
  return ctx;
}
