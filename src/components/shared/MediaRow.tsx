import type { ReactNode } from "react";
import styles from "./MediaRow.module.css";

interface MediaRowProps {
  thumbnail: string | null;
  /** Shown in the thumbnail slot when there is no preview frame (e.g. "HLS"). */
  fallbackLabel: string;
  title: string;
  subtitle?: string;
  /** Extra content under the text (progress bar, status line…). */
  body?: ReactNode;
  /** Trailing actions. */
  actions: ReactNode;
}

/** Shared list row for a media: used by the search results and by the downloads list. */
export function MediaRow({ thumbnail, fallbackLabel, title, subtitle, body, actions }: MediaRowProps) {
  return (
    <li className={styles.row}>
      {thumbnail ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={thumbnail} alt="" className={styles.thumb} />
      ) : (
        <div className={`${styles.thumb} ${styles.placeholder}`}>{fallbackLabel}</div>
      )}
      <div className={styles.info}>
        <span className={styles.title} title={title}>
          {title}
        </span>
        {subtitle && (
          <span className={styles.subtitle} title={subtitle}>
            {subtitle}
          </span>
        )}
        {body}
      </div>
      <div className={styles.actions}>{actions}</div>
    </li>
  );
}
