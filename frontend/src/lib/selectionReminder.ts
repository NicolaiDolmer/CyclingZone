// #4983 — den synlige påmindelse før trup-udtagelsesfristen: rene funktioner
// bag nav-markeringen (Layout.jsx) og fristen i planlægningssidens hoved
// (PlanningHeadLine.tsx). Samme opskrift som navBadges.js/navDots:
// logikken bor i en test-bar fil, React-wiringen bliver i fladen.
//
// Kilden til tallene er backend (`GET /api/me/selection-reminder`,
// backend/lib/selectionDeadlineReminder.js). Klienten gen-beregner ALDRIG
// hverken fristen eller "trup mangler" — den ville uundgåeligt divergere fra
// #2180's sweep og #4038's optælling. Her oversættes serverens svar kun til
// tone-klasser og et tids-format.

export type SelectionReminderTone = "none" | "warning" | "urgent";

export interface SelectionReminderRace {
  id: string;
  name: string;
  race_class?: string | null;
  deadline_at: string;
  hours_until: number;
  entry_count: number;
  target_size: number;
  /** Deltagelses-gulvet (MIN_RACE_ENTRIES). Kommer færdigt fra serveren. */
  min_size?: number;
  /** Truppen er under gulvet — holdet stiller ikke op. Serverens vurdering. */
  will_not_start?: boolean;
  tone: SelectionReminderTone;
}

export interface SelectionReminder {
  enabled: boolean;
  tone: SelectionReminderTone;
  count: number;
  races: SelectionReminderRace[];
  window_hours: number | null;
  urgent_hours: number | null;
}

export const EMPTY_SELECTION_REMINDER: SelectionReminder = {
  enabled: true,
  tone: "none",
  count: 0,
  races: [],
  window_hours: null,
  urgent_hours: null,
};

const TONES = new Set<SelectionReminderTone>(["none", "warning", "urgent"]);

function toTone(value: unknown): SelectionReminderTone {
  return TONES.has(value as SelectionReminderTone) ? (value as SelectionReminderTone) : "none";
}

/**
 * Er rækken et brugbart løb? Uden tjekket ville `races: [null]` eller en halv
 * række slippe igennem: boksen linker til `/races/undefined`, viser tomme felter
 * og en frist der ikke findes. Kun de felter fladen faktisk læser kræves —
 * `race_class`, `min_size` og `will_not_start` er valgfrie i kontrakten.
 */
function isValidRace(race: unknown): race is SelectionReminderRace {
  if (!race || typeof race !== "object") return false;
  const r = race as Record<string, unknown>;
  return (
    typeof r.id === "string" && r.id.length > 0 &&
    typeof r.name === "string" &&
    typeof r.deadline_at === "string" && Number.isFinite(Date.parse(r.deadline_at)) &&
    typeof r.hours_until === "number" && Number.isFinite(r.hours_until) &&
    typeof r.entry_count === "number" && Number.isFinite(r.entry_count) &&
    typeof r.target_size === "number" && Number.isFinite(r.target_size)
  );
}

/**
 * Normaliserer serverens svar. Et ufuldstændigt eller uventet svar bliver til
 * "ingen påmindelse" — en markering der lyver er værre end ingen markering, og
 * Layout mounter dette på hver eneste side. Alt-eller-intet på `races`: én
 * ubrugelig række betyder at kontrakten er brudt, og så er tælleren i
 * navigationen heller ikke til at stole på.
 */
export function normalizeSelectionReminder(payload: unknown): SelectionReminder {
  const raw = (payload ?? {}) as Record<string, unknown>;
  const rawRaces = Array.isArray(raw.races) ? raw.races : [];
  const races = rawRaces.every(isValidRace) ? (rawRaces as SelectionReminderRace[]) : [];
  const enabled = raw.enabled !== false;
  if (!enabled || !races.length) {
    return {
      ...EMPTY_SELECTION_REMINDER,
      enabled,
      window_hours: typeof raw.window_hours === "number" ? raw.window_hours : null,
      urgent_hours: typeof raw.urgent_hours === "number" ? raw.urgent_hours : null,
    };
  }
  return {
    enabled: true,
    tone: toTone(raw.tone),
    count: typeof raw.count === "number" ? raw.count : races.length,
    races: races.map((race) => ({ ...race, tone: toTone(race?.tone) })),
    window_hours: typeof raw.window_hours === "number" ? raw.window_hours : null,
    urgent_hours: typeof raw.urgent_hours === "number" ? raw.urgent_hours : null,
  };
}

/**
 * Tonen for nav-markeringen ved ét menupunkt. Samme item-specifikke opslags-
 * recipe som resolveNavBadgeCount/resolveNavDot: et punkt uden `dot: true`
 * markeres aldrig, uanset hvad kortet indeholder for den `to`.
 */
export function resolveNavDotTone(
  item: { to?: string; dot?: boolean } | null | undefined,
  dotTones: Record<string, SelectionReminderTone | undefined> | null | undefined,
): SelectionReminderTone {
  if (!item?.dot || !item.to) return "none";
  return toTone(dotTones?.[item.to]);
}

// Gul og rød er de eksisterende status-tokens (--warning/--danger), ikke nye
// farver. Ingen skygger, hairline-border — TASTE P3/P8.
export const NAV_DOT_TONE_CLASS: Record<Exclude<SelectionReminderTone, "none">, string> = {
  warning: "bg-cz-warning",
  urgent: "bg-cz-danger",
};

export const REMINDER_TEXT_TONE_CLASS: Record<Exclude<SelectionReminderTone, "none">, string> = {
  warning: "text-cz-warning",
  urgent: "text-cz-danger",
};

export type DeadlineCountdown =
  | { unit: "past"; value: 0 }
  | { unit: "minutes" | "hours" | "days"; value: number };

/**
 * Tid til fristen som ét tal + én enhed, så fladen holder sig til én kort
 * streng ("in 6h") i stedet for en sætning. Under en time vises minutter,
 * under to døgn timer, derover hele dage. Nedrunding hele vejen: "in 1h" må
 * aldrig stå når der er 65 minutter tilbage — påmindelsen skal hellere haste
 * lidt for meget end for lidt.
 *
 * "past"-grenen er bevidst UOPNÅELIG i dag og bliver stående som værn:
 * serveren filtrerer allerede startede løb fra (`startMs <= nowMs → continue`,
 * selectionWarningSweep.js), så `hours_until` er altid positiv i et gyldigt
 * svar. Men tallet kommer fra netværket, og `normalizeSelectionReminder`
 * validerer det ikke — uden grenen ville et negativt eller NaN-felt (ændret
 * serverkontrakt, proxy der roder med JSON) rendere "in -3h" eller "in NaN h" i
 * navigationens vigtigste advarsel. i18n-nøglen `selectionReminder.deadlinePassed`
 * (en+da) findes udelukkende for denne gren og skal derfor blive.
 */
export function deadlineCountdown(hoursUntil: number): DeadlineCountdown {
  if (!Number.isFinite(hoursUntil) || hoursUntil <= 0) return { unit: "past", value: 0 };
  if (hoursUntil < 1) return { unit: "minutes", value: Math.max(1, Math.floor(hoursUntil * 60)) };
  if (hoursUntil < 48) return { unit: "hours", value: Math.floor(hoursUntil) };
  return { unit: "days", value: Math.floor(hoursUntil / 24) };
}

/**
 * #8069 T01: skal Planlaegnings sidehoved vise en fristlinje? Bruges af siden til
 * kun at give PageHeader en undertitel, naar der er noget at vise (ellers
 * renderer PageHeader et tomt <p> med margen, og hovedet bliver hoejere).
 */
export function hasHeaderDeadline(reminder: SelectionReminder | null | undefined): boolean {
  return Boolean(reminder?.enabled && reminder.tone !== "none" && reminder.races?.length);
}

/**
 * #8069 T01: hvilket loeb fristen i Planlaegnings sidehoved handler om. Det
 * tidligste loeb, men ved roed samlet tone det tidligste ROEDE loeb, saa
 * "Holdet stiller ikke op" og fristen beskriver samme loeb (Codex-review #8317;
 * jf. backend/lib/selectionDeadlineReminder.test.js: 6/8 om 4 t + 5/8 om 8 t).
 */
export function pickHeaderRace(reminder: SelectionReminder): SelectionReminderRace | null {
  if (!reminder?.races?.length) return null;
  const urgent = reminder.tone === "urgent" ? reminder.races.filter((race) => race.tone === "urgent") : [];
  const pool = urgent.length ? urgent : reminder.races;
  return pool.reduce((a, b) => (b.hours_until < a.hours_until ? b : a));
}

/** #8339: under saa mange timer til fristen er den gul i den nye planlaegningssides hoved. */
export const HEAD_DEADLINE_SOON_HOURS = 24;

/** #8339: fristen i den nye planlaegningssides hoved: timer til den, og tonen (roed fra serveren, gul under 24 t). */
export function headDeadline(reminder: SelectionReminder | null | undefined): { hours: number; tone: SelectionReminderTone } | null {
  if (!reminder || !hasHeaderDeadline(reminder)) return null;
  const race = pickHeaderRace(reminder);
  if (!race) return null;
  if (reminder.tone === "urgent") return { hours: race.hours_until, tone: "urgent" };
  return { hours: race.hours_until, tone: race.hours_until < HEAD_DEADLINE_SOON_HOURS ? "warning" : "none" };
}
