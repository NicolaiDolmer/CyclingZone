// Sentry CYCLINGZONE-C2: et 200-svar uden de felter, visningen bruger (fx
// afbrudt JSON, som readAdminJson gør til {}), skal give en fejlbesked, ikke
// vælte admin-siden. Tjekket dækker alt, hvad ValuationPreviewSection læser.
const isObject = (v) => v != null && typeof v === "object" && !Array.isArray(v);

export const isPreviewPayload = (json) =>
  isObject(json)
  && Array.isArray(json.coefficients)
  && Array.isArray(json.riders)
  && isObject(json.model)
  && isObject(json.distribution)
  && Number.isFinite(json.distribution.count)
  && isObject(json.distribution.old)
  && isObject(json.distribution.new);
