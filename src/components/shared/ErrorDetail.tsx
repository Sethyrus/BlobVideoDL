export function ErrorDetail({ detail }: { detail?: string }) {
  if (!detail) return null;
  return (
    <details className="error-detail">
      <summary>Ver detalles</summary>
      <pre>{detail}</pre>
    </details>
  );
}
