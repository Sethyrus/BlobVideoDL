import { createLimiter, type Limiter } from "./limiter";

/**
 * Each analysis boots a full Chromium instance, so cap concurrent runs: the UI only starts
 * one at a time, but several tabs (or a script hitting the API) could otherwise exhaust RAM.
 */
export const MAX_CONCURRENT_ANALYSES = 2;

type GlobalLimits = typeof globalThis & { __blobdlAnalyzeLimiter?: Limiter };

const globalForLimits = globalThis as GlobalLimits;
export const analyzeLimiter: Limiter =
  globalForLimits.__blobdlAnalyzeLimiter ?? createLimiter(MAX_CONCURRENT_ANALYSES);
globalForLimits.__blobdlAnalyzeLimiter = analyzeLimiter;
