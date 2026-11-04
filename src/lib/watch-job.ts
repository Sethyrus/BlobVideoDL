import type { StreamEvent } from "./types";

export function errorDetailOf(err: unknown): string | undefined {
  const detail = err instanceof Error ? (err as Error & { detail?: unknown }).detail : undefined;
  return typeof detail === "string" ? detail : undefined;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/**
 * Subscribes to a job's SSE stream and forwards every event to `onEvent`.
 * Resolves with the job's final status ("done" or "cancelled"); rejects on an
 * error status, a lost connection, or when `signal` aborts (AbortError).
 */
export function watchJob(
  id: string,
  onEvent: (data: StreamEvent) => void,
  signal?: AbortSignal
): Promise<"done" | "cancelled"> {
  return new Promise((resolve, reject) => {
    const source = new EventSource(`/api/download/${id}/stream`);

    const onAbort = () => {
      source.close();
      reject(Object.assign(new Error("Observación cancelada."), { name: "AbortError" }));
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (fn: () => void) => {
      source.close();
      signal?.removeEventListener("abort", onAbort);
      fn();
    };

    source.onmessage = (event) => {
      const data = JSON.parse(event.data) as StreamEvent;

      if (data.status === "error") {
        finish(() => reject(Object.assign(new Error(data.error || data.message), { detail: data.errorDetail })));
        return;
      }

      onEvent(data);

      if (data.status === "cancelled") finish(() => resolve("cancelled"));
      else if (data.status === "done") finish(() => resolve("done"));
    };

    source.onerror = () => {
      finish(() => reject(new Error("Se perdió la conexión con el servidor.")));
    };
  });
}
