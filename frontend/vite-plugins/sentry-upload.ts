import process from "node:process";

// Om buildet må sende source maps og release til Sentry (#5160, #9089).
// Kræver token, org og project, og aldrig i et e2e-build (VITE_E2E=1): et
// testbuild må ikke oprette releases eller uploade source maps til prod, heller
// ikke når shell'en har arvet rigtige Sentry-credentials (kontrol 5, 18/12).
export function sentryUploadEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.VITE_E2E === "1") return false;
  return Boolean(env.SENTRY_AUTH_TOKEN && env.SENTRY_ORG && env.SENTRY_PROJECT);
}
