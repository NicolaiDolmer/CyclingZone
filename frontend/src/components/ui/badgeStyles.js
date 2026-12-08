// Status = farve baerer betydning. Tone -> cz-semantiske farver.
import { SENTENCE_CASE } from "./sentenceCase.ts";

export const STATUS_TONE = {
  live: "info",
  won: "success",
  outbid: "danger",
  closing: "warning",
  info: "info",
  // #3858 (Race Centre): "et loeb koerer NU" er den roede broadcast-markoer i
  // den godkendte mockup. `live` er allerede optaget af auktions-betydningen
  // (info-tonet "budrunden er aaben"), saa race-live faar sin egen noegle i
  // stedet for at omdefinere en eksisterende status.
  raceLive: "danger",
};

const TONE_TEXT = {
  info: "text-cz-info",
  success: "text-cz-success",
  danger: "text-cz-danger",
  warning: "text-cz-warning",
};
const TONE_BG = {
  info: "bg-cz-info/10",
  success: "bg-cz-success/10",
  danger: "bg-cz-danger/10",
  warning: "bg-cz-warning/10",
};

const BC_BASE =
  `inline-flex items-center gap-1.5 font-data text-2xs font-semibold uppercase tracking-[.08em] tabular-nums ${SENTENCE_CASE}`;

export function statusBadgeClass(state, { emphasis = false } = {}) {
  const tone = STATUS_TONE[state] ?? "info";
  const parts = [BC_BASE, TONE_TEXT[tone]];
  if (emphasis) parts.push("rounded-cz px-2 py-0.5", TONE_BG[tone]);
  return parts.join(" ");
}

const TAG_BASE =
  `inline-flex items-center font-data text-3xs font-semibold uppercase tracking-[.08em] text-cz-2 ${SENTENCE_CASE}`;

export function categoryTagClass({ dense = false } = {}) {
  if (dense) return `${TAG_BASE} tracking-widest pl-2 border-l-2 border-cz-accent`;
  return `${TAG_BASE} rounded-cz border border-cz-border bg-cz-subtle px-2 py-0.5`;
}

// #9065 (TASTE, ejer godkendt 01c 3/12) — ÉN badge-anatomi for spillets små
// mærker (status, alder, salg). 20 px høj, 5 px hjørner (rounded-cz), hårstreg,
// 11 px halvfed, sætningsstil (ingen versaler/spærring), aldrig skygge.
// Neutral er standarden; farve kun når den betyder noget, og altid sammen med
// et ord (WCAG 1.4.1: farve alene bærer ikke betydning).
export const BADGE_TONES = ["neutral", "info", "success", "warning", "danger"];

const BADGE_TONE = {
  neutral: "border-cz-border text-cz-2",
  info: "border-cz-info/35 bg-cz-info/12 text-cz-info",
  success: "border-cz-success/35 bg-cz-success/12 text-cz-success-t",
  warning: "border-cz-warning/35 bg-cz-warning/12 text-cz-warning-t",
  danger: "border-cz-danger/35 bg-cz-danger/12 text-cz-danger-t",
};

const BADGE_BASE =
  "inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-cz border px-1.5 font-data text-2xs font-semibold leading-none tabular-nums";

export function badgeClass(tone = "neutral") {
  return `${BADGE_BASE} ${BADGE_TONE[tone] ?? BADGE_TONE.neutral}`;
}
