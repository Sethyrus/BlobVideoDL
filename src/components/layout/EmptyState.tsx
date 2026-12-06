import styles from "./EmptyState.module.css";

/** First-run hint, shown only while there is no search and no download to look at. */
export function EmptyState() {
  return (
    <div className={styles.empty}>
      <h2>Descarga un vídeo de cualquier página</h2>
      <p>
        Pega arriba el enlace de la página donde se reproduce. Buscaremos los vídeos disponibles y podrás elegir la
        calidad.
      </p>
      <p>Si la página pide una verificación o el modo automático no funciona, activa el modo manual y reproduce el
        vídeo, debería detectarse automáticamente.</p>
    </div>
  );
}
