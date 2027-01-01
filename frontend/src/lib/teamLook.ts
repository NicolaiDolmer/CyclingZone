// #5115: the choices on the "Team look" page. The rules for what a look may be are in teamIdentity.ts.
import {
  accentColorsFor, colorContrast, colorDistance, letterOptions, nameColorsFor, resolveLivery, type Livery, type TeamColor,
} from "./teamIdentity.ts";

export type LookDraft = { livery: Livery; team_country: string | null; manager_country: string | null };
export type OwnIdentity = {
  team_id: string;
  team_name: string;
  livery: Livery | null;
  version: number;
  team_country: string | null;
  team_country_next: string | null;
  team_country_next_season: number | null;
  manager_country: string | null;
};

/** The three ready-made looks, as in the approved design. */
export const SUGGESTIONS: readonly Livery[] = [
  { main: "navy", name: "white", accent: "yellow", wordmark: "italic", mark: "split", letters: null, kit: "diagonal", kit_order: 0, glasses: "shield", lens: "gold" },
  { main: "black", name: "white", accent: "lime", wordmark: "cut", mark: "speed", letters: null, kit: "contrast_sleeves", kit_order: 0, glasses: "half_frame", lens: "green" },
  { main: "white", name: "navy", accent: "red", wordmark: "wide", mark: "plain", letters: null, kit: "chest_band", kit_order: 0, glasses: "full_frame", lens: "blue" },
];

/** Sets one colour and moves the others along when they can no longer be used with it. */
export function withColor(livery: Livery, part: "main" | "name" | "accent", color: TeamColor): Livery {
  const next = { ...livery, [part]: color };
  if (!nameColorsFor(next.main).includes(next.name)) {
    next.name = colorContrast("white", next.main) > colorContrast("black", next.main) ? "white" : "black";
  }
  const accents = accentColorsFor(next.main, next.name);
  if (!accents.includes(next.accent)) {
    next.accent = accents.reduce((a, b) => (colorDistance(b, next.main) > colorDistance(a, next.main) ? b : a));
  }
  return next;
}

/** The letters to choose from. Letters saved under an earlier team name stay on the list. */
export function lettersToChoose(teamName: string, letters: string | null): string[] {
  const options = letterOptions(teamName);
  return letters && !options.includes(letters) ? [...options, letters] : options;
}

/** The first choice is the standard one: stored as "follow the team's name". */
export const lettersToStore = (teamName: string, letters: string) => (letters === letterOptions(teamName)[0] ? null : letters);

export function savedLook(identity: OwnIdentity): LookDraft {
  const { team_id, team_name, livery } = identity;
  return {
    livery: { ...resolveLivery(team_id, team_name, livery), letters: livery?.letters ?? null },
    team_country: identity.team_country_next ?? identity.team_country,
    manager_country: identity.manager_country,
  };
}

const sameLivery = (a: Livery, b: Livery) => (Object.keys(a) as (keyof Livery)[]).every((key) => a[key] === b[key]);

/** What to send: only what the player changed, or null when nothing is. */
export function changes(saved: LookDraft, draft: LookDraft): Partial<LookDraft> | null {
  const out: Partial<LookDraft> = {};
  if (!sameLivery(saved.livery, draft.livery)) out.livery = draft.livery;
  if (saved.team_country !== draft.team_country) out.team_country = draft.team_country;
  if (saved.manager_country !== draft.manager_country) out.manager_country = draft.manager_country;
  return Object.keys(out).length ? out : null;
}

/** Up to five neighbours in the standings, with the player's own team in the middle where it can be. */
export function rowsAround<T extends { team_id: string }>(rows: readonly T[], teamId: string, size = 5): (T & { rank: number })[] {
  const own = rows.findIndex((row) => row.team_id === teamId);
  if (own < 0) return [];
  const start = Math.max(0, Math.min(own - Math.floor(size / 2), rows.length - size));
  return rows.map((row, i) => ({ ...row, rank: i + 1 })).slice(start, start + size);
}
