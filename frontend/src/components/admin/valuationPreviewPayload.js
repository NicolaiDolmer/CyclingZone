// Sentry CYCLINGZONE-C2: et 200-svar uden disse felter (fx afbrudt JSON, som
// readAdminJson gør til {}) skal give en fejlbesked, ikke vælte admin-siden.
export const isPreviewPayload = (json) =>
  Array.isArray(json?.coefficients) && Array.isArray(json?.riders) && json?.model != null && json?.distribution != null;
