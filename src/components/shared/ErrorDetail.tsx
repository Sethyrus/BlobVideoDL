import styles from "./ErrorDetail.module.css";

export function ErrorDetail({ detail }: { detail?: string }) {
  if (!detail) return null;
  return (
    <details className={styles.details}>
      <summary>Detalles técnicos</summary>
      <pre>{detail}</pre>
    </details>
  );
}
