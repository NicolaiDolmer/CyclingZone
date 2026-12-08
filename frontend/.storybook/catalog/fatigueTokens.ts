// #8325. Catalog-only display zones use the existing light and dark semantic tokens.
export const FATIGUE_RING_ZONES = {
  green: { color: "var(--color-cz-success)" },
  yellow: { start: 40, color: "var(--color-cz-warning)" },
  red: { start: 70, color: "var(--color-cz-danger)" },
} as const;
