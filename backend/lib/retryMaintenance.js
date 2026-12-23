import { withSupabaseRetry } from "./supabaseErrorNormalize.js";

// Only for operations that can safely complete twice after a lost response.
// Rebuild the PostgREST builder on retry, preserving the original date/cutoff.
export function retryMaintenance(request, sleepFn) {
  return withSupabaseRetry(async () => {
    const { error, status } = await request();
    if (!error) return;
    // Some gateways supply plain text rather than the usual Cloudflare HTML.
    if (status === 522) throw new Error("ETIMEDOUT (Supabase 522)");
    throw error;
  }, { retries: 1, delayMs: 5_000, sleepFn });
}
