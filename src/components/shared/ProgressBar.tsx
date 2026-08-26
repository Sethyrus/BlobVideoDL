export function ProgressBar({ percent }: { percent: number | null }) {
  return (
    <div className="progress-bar">
      <div
        className={`progress-fill ${percent === null ? "indeterminate" : ""}`}
        style={percent !== null ? { width: `${percent}%` } : undefined}
      />
    </div>
  );
}
