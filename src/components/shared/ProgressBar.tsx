import styles from "./ProgressBar.module.css";

/** Determinate when `percent` is a number, otherwise an indeterminate sweep. */
export function ProgressBar({ percent, label }: { percent: number | null; label: string }) {
  const value = percent === null ? undefined : Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div
      className={styles.track}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
    >
      <div
        className={`${styles.fill} ${value === undefined ? styles.indeterminate : ""}`}
        style={value !== undefined ? { width: `${value}%` } : undefined}
      />
    </div>
  );
}
