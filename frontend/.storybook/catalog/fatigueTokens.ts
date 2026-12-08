// #8325. The chart amber is shaded with each theme's warning token to keep
// the stroke at WCAG AA non-text contrast on the catalog canvas.
export const FATIGUE_RING_ZONES = {
  green: { color: "var(--color-cz-success)" },
  yellow: { start: 40, color: "color-mix(in srgb, rgb(var(--cz-chart-4)) 45%, var(--color-cz-warning))" },
  red: { start: 70, color: "var(--color-cz-danger)" },
} as const;
