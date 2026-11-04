import type { ReactNode } from "react";
import styles from "./Section.module.css";

/** Titled block of the main screen, with optional trailing actions. */
export function Section({
  title,
  note,
  actions,
  children,
}: {
  title: string;
  note?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={styles.section}>
      <div className={styles.header}>
        <h2 className={styles.title}>{title}</h2>
        {note && <span className={styles.note}>{note}</span>}
        <span className={styles.spacer} />
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Bordered list whose rows are separated by hairlines. */
export function RowList({ children }: { children: ReactNode }) {
  return <ul className={styles.list}>{children}</ul>;
}
