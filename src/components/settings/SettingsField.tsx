import type { ReactNode } from "react";
import styles from "./SettingsField.module.css";

export function SettingsField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.field}>
      <label className={styles.label}>{label}</label>
      {children}
    </div>
  );
}
