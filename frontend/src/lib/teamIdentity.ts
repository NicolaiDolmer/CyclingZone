// #5115: a team's look (colours, wordmark, letter mark, jersey, glasses) as pure data and rules.
//
// THE SAME FILE LIVES IN TWO PLACES: backend/lib/teamIdentity.ts and
// frontend/src/lib/teamIdentity.ts. Railway and Vercel each build only their own folder, so
// neither can import the other's. teamIdentity.test.ts fails if they differ by a single byte.
// Edit one, copy it to the other.
//
// The specification is the design the owner approved on 22/12 (#5115): 24 fixed colours, three
// team colours, 8 wordmark styles, 8 letter mark styles, 1-3 letters, 6 jersey patterns with 3
// colour orders, one of 3 glasses with one of 8 lenses for all the team's riders (the frame follows
// the accent colour). The sponsor on the jersey is not a choice: it is the team's own contract. No upload. Nothing here touches sport, economy or academy geography.

export const TEAM_COLORS = {
  white: "#ffffff", sand: "#e3cf9f", silver: "#bcc3cc", grey: "#6b7280", black: "#101216", yellow: "#ffe03a",
  amber: "#f5a800", orange: "#f26a1b", red: "#e0202f", burgundy: "#7a1626", coral: "#ff8a7a", light_pink: "#f9b4d3",
  pink: "#f0389a", purple: "#6a2c9c", lavender: "#ab95ee", light_blue: "#5cc0f7", blue: "#1767e0", navy: "#14285c",
  petrol: "#0b7f8c", mint: "#8fe3c8", lime: "#b4e02f", green: "#1fa650", forest: "#0c4f38", brown: "#82502a",
} as const;
export type TeamColor = keyof typeof TEAM_COLORS;
export const TEAM_COLOR_KEYS = Object.keys(TEAM_COLORS) as TeamColor[];

export const WORDMARK_STYLES = ["italic", "lowercase", "wide", "narrow", "stripes", "cut", "box", "two_colour"] as const;
export const MARK_STYLES = ["plain", "split", "cut", "speed", "narrow", "line", "ring", "field"] as const;
export const KIT_PATTERNS = ["plain", "chest_band", "shoulder_band", "diagonal", "halves", "contrast_sleeves"] as const;
/** Which team colour is the jersey's base, pattern and collar. Livery.kit_order is the index. */
export const KIT_ORDERS = [
  ["main", "accent", "name"],
  ["accent", "main", "name"],
  ["name", "main", "accent"],
] as const;

export const GLASSES_MODELS = ["shield", "full_frame", "half_frame"] as const;
/** Lens colour and its reflection. */
export const LENSES = {
  smoke: ["#23272f", "#59616f"], gold: ["#c9961a", "#f2d27a"], blue: ["#1767c9", "#7cc0f5"], green: ["#17805a", "#7ed8ad"],
  red: ["#c92f36", "#f59a86"], clear: ["#d5dee2", "#f7fafb"], purple: ["#6a3fb5", "#b99cf0"], orange: ["#dd6315", "#f9b273"],
} as const;
export type Lens = keyof typeof LENSES;
export const LENS_KEYS = Object.keys(LENSES) as Lens[];

/** The name colour must be readable on the main colour. */
export const MIN_NAME_CONTRAST = 3.5;
/** The accent only has to be seen: some contrast, and a clearly different colour (OKLab x 100). */
export const MIN_ACCENT_CONTRAST = 1.7;
export const MIN_ACCENT_DISTANCE = 18;
export const MAX_LETTERS = 3;

export type Livery = {
  main: TeamColor;
  name: TeamColor;
  accent: TeamColor;
  wordmark: (typeof WORDMARK_STYLES)[number];
  mark: (typeof MARK_STYLES)[number];
  /** The player's own choice. null = follow the team's name. */
  letters: string | null;
  kit: (typeof KIT_PATTERNS)[number];
  kit_order: number;
  glasses: (typeof GLASSES_MODELS)[number];
  lens: Lens;
};

const linear = (color: TeamColor) => [1, 3, 5].map((i) => {
  const c = parseInt(TEAM_COLORS[color].slice(i, i + 2), 16) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}) as [number, number, number];

function luminance(color: TeamColor): number {
  const [r, g, b] = linear(color);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast, 1 to 21. */
export function colorContrast(a: TeamColor, b: TeamColor): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function oklab(color: TeamColor): [number, number, number] {
  const [r, g, b] = linear(color);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Distance between two colours as the eye sees it (OKLab x 100). */
export function colorDistance(a: TeamColor, b: TeamColor): number {
  const [p, q] = [oklab(a), oklab(b)];
  return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

// Lists draw a look per row, so each answer is worked out once.
const known = new Map<string, TeamColor[]>();
function once(key: string, find: () => TeamColor[]): TeamColor[] {
  let colours = known.get(key);
  if (!colours) known.set(key, colours = find());
  return colours;
}

export function nameColorsFor(main: TeamColor): TeamColor[] {
  return once(main, () => TEAM_COLOR_KEYS.filter((c) => colorContrast(c, main) >= MIN_NAME_CONTRAST));
}

export function accentColorsFor(main: TeamColor, name: TeamColor): TeamColor[] {
  return once(`${main} ${name}`, () => TEAM_COLOR_KEYS.filter((c) => c !== name
    && colorContrast(c, main) >= MIN_ACCENT_CONTRAST && colorDistance(c, main) >= MIN_ACCENT_DISTANCE));
}

const SMALL_WORDS = new Set([
  "cycling", "team", "racing", "pro", "inc", "continental", "velo", "club", "colombia", "project", "cyclisme", "devo",
]);

/** "Boonen Racing Team" -> ["Boonen", "Racing Team"]. The first word is always large. */
export function splitTeamName(teamName: string): [large: string, small: string] {
  const words = teamName.trim().split(/\s+/);
  let i = words.length;
  while (i > 1 && SMALL_WORDS.has(words[i - 1].toLowerCase())) i--;
  return [words.slice(0, i).join(" "), words.slice(i).join(" ")];
}

const firstLetters = (text: string, count: number) => [...text].slice(0, count).join("");

/** The 1-3 letters a team can choose between. The first one is used until the player chooses. */
export function letterOptions(teamName: string): string[] {
  const read = (text: string) => text.toUpperCase().split(/[\s-]+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  const large = read(splitTeamName(teamName)[0]);
  const words = large.length ? large : read(teamName);
  if (!words.length) return ["T"];
  const options = [
    firstLetters(words[0], 1),
    firstLetters(words.map((word) => firstLetters(word, 1)).join(""), MAX_LETTERS),
    firstLetters(words[0], 2),
  ];
  if ([...words[0]].length <= MAX_LETTERS) options.push(words[0]);
  return [...new Set(options)];
}

export type LiveryCheck = { ok: true; livery: Livery } | { ok: false; field: keyof Livery };

/**
 * Checks a complete look against the allowed lists and the colour rules. `keepLetters` is what the
 * team has saved already: letters the player chose survive a new team name.
 */
export function checkLivery(input: unknown, teamName: string, keepLetters: string | null = null): LiveryCheck {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => list.includes(value as T);
  const { main, name, accent, wordmark, mark, kit, glasses, lens } = raw;
  const letters = raw.letters ?? null;
  const order = raw.kit_order;
  if (!oneOf(TEAM_COLOR_KEYS, main)) return { ok: false, field: "main" };
  if (!oneOf(nameColorsFor(main), name)) return { ok: false, field: "name" };
  if (!oneOf(accentColorsFor(main, name), accent)) return { ok: false, field: "accent" };
  if (!oneOf(WORDMARK_STYLES, wordmark)) return { ok: false, field: "wordmark" };
  if (!oneOf(MARK_STYLES, mark)) return { ok: false, field: "mark" };
  if (letters !== null && letters !== keepLetters && !oneOf(letterOptions(teamName), letters)) return { ok: false, field: "letters" };
  if (!oneOf(KIT_PATTERNS, kit)) return { ok: false, field: "kit" };
  if (typeof order !== "number" || !Number.isInteger(order) || !KIT_ORDERS[order]) return { ok: false, field: "kit_order" };
  if (!oneOf(GLASSES_MODELS, glasses)) return { ok: false, field: "glasses" };
  if (!oneOf(LENS_KEYS, lens)) return { ok: false, field: "lens" };
  return { ok: true, livery: { main, name, accent, wordmark, mark, letters: letters as string | null, kit, kit_order: order, glasses, lens } };
}

/** Colour sets for teams that have not chosen: main, name, accent. Every set passes checkLivery. */
export const DEFAULT_COLOR_SETS: readonly (readonly [TeamColor, TeamColor, TeamColor])[] = [
  ["navy", "white", "yellow"], ["navy", "white", "red"], ["navy", "white", "light_blue"], ["navy", "amber", "white"],
  ["black", "white", "lime"], ["black", "white", "red"], ["black", "yellow", "white"], ["black", "white", "pink"],
  ["black", "sand", "white"], ["black", "mint", "white"], ["white", "navy", "red"], ["white", "black", "orange"],
  ["white", "forest", "green"], ["white", "blue", "navy"], ["white", "burgundy", "navy"], ["white", "purple", "pink"],
  ["red", "white", "navy"], ["red", "white", "black"], ["red", "yellow", "white"], ["blue", "white", "yellow"],
  ["blue", "white", "navy"], ["blue", "white", "light_blue"], ["yellow", "black", "red"], ["yellow", "navy", "blue"],
  ["orange", "black", "white"], ["orange", "navy", "white"], ["forest", "white", "yellow"], ["forest", "white", "mint"],
  ["forest", "sand", "white"], ["burgundy", "white", "sand"], ["burgundy", "white", "light_blue"], ["burgundy", "white", "light_pink"],
  ["purple", "white", "yellow"], ["purple", "white", "mint"], ["petrol", "white", "navy"], ["petrol", "white", "yellow"],
  ["light_blue", "navy", "white"], ["light_blue", "black", "white"], ["pink", "white", "navy"], ["green", "black", "white"],
  ["green", "navy", "white"], ["lime", "black", "forest"], ["mint", "navy", "petrol"], ["amber", "black", "white"],
  ["amber", "navy", "white"], ["silver", "black", "red"], ["silver", "navy", "blue"], ["sand", "forest", "burgundy"],
];

/**
 * FNV-1a with a final mix. Stable across machines and releases: a team without its own choice never
 * changes look. Without the mix the low bits of two parts move together, and every team with the same
 * wordmark style would get the same letter mark style too.
 */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The look of a team that has not chosen, AI teams included. Needs only the team's id. */
export function defaultLivery(teamId: string): Livery {
  const pick = <T>(list: readonly T[], part: string): T => list[hash(`${part}:${teamId}`) % list.length];
  const [main, name, accent] = pick(DEFAULT_COLOR_SETS, "colors");
  return {
    main, name, accent,
    wordmark: pick(WORDMARK_STYLES, "wordmark"),
    mark: pick(MARK_STYLES, "mark"),
    letters: null,
    kit: pick(KIT_PATTERNS, "kit"),
    kit_order: hash(`kit_order:${teamId}`) % KIT_ORDERS.length,
    glasses: pick(GLASSES_MODELS, "glasses"),
    lens: pick(LENS_KEYS, "lens"),
  };
}

/** What to draw: the saved look if there is a valid one, else the default. Letters are always filled in. */
export function resolveLivery(teamId: string, teamName: string, saved: unknown): Livery & { letters: string } {
  const kept = (saved as { letters?: unknown } | null)?.letters;
  const check = saved ? checkLivery(saved, teamName, typeof kept === "string" ? kept : null) : null;
  const livery = check?.ok ? check.livery : defaultLivery(teamId);
  return { ...livery, letters: livery.letters ?? letterOptions(teamName)[0] };
}
