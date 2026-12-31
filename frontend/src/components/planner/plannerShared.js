// Season Planner — delte konstanter + rene geometri/format-hjælpere for cockpittet.
//
// Palette bruger appens CSS-tokens (ikke hardcodet hex) så master-canvasset temaer
// korrekt i BÅDE lyst (chalk/navy/gold, som mockuppen) og mørkt tema. De "navy"
// elementer (realiseret kurve, build/taper-skygge) bruger --text-1 (primær-blæk),
// der er mørkt på chalk og lyst på mørk baggrund — altid synligt.

export const CZ = {
  ink: "var(--text-1)",
  t2: "var(--text-2)",
  t3: "var(--text-3)",
  card: "var(--bg-card)",
  body: "var(--bg-body)",
  subtle: "var(--bg-subtle)",
  border: "var(--border)",
  gold: "rgb(var(--accent))",
  goldDeep: "rgb(var(--accent-t))",
};

const DAY_MS = 86_400_000;

// "YYYY-MM-DD" → CET-kalenderdag-ordinal (spejl af backend racePeakPlans.
// dateStringToOrdinal, så frontend-vinduer og motor-vinduer ligger på samme skala).
export function dateToOrdinal(dateStr) {
  if (!dateStr) return null;
  const ms = Date.parse(`${String(dateStr).slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(ms) ? ms / DAY_MS : null;
}

// Ordinal → { year, monthIndex, day } (UTC, som ordinalen blev udledt i).
function ordinalToParts(ord) {
  const d = new Date(ord * DAY_MS);
  return { year: d.getUTCFullYear(), monthIndex: d.getUTCMonth(), day: d.getUTCDate() };
}

// Måneds-ticks (den 1. i hver måned) inden for [startOrd, endOrd] til den tids-
// proportionale kalender-akse. monthsLabels = 12-element lokaliseret array.
export function monthTicks(startOrd, endOrd, monthsLabels) {
  const ticks = [];
  if (startOrd == null || endOrd == null || endOrd <= startOrd) return ticks;
  const start = ordinalToParts(Math.floor(startOrd));
  let y = start.year, m = start.monthIndex;
  for (let guard = 0; guard < 48; guard++) {
    const ord = Date.parse(`${y}-${String(m + 1).padStart(2, "0")}-01T00:00:00Z`) / DAY_MS;
    if (ord > endOrd) break;
    if (ord >= startOrd) ticks.push({ ord, label: monthsLabels?.[m] ?? String(m + 1) });
    m += 1;
    if (m > 11) { m = 0; y += 1; }
  }
  return ticks;
}

// Fordel datoerne over kurverne paa faste raekker (0 = taettest paa kurverne), saa to aldrig ligger oven i
// hinanden. Laveste `priority` faar pladsen foerst; en etiket uden plads udelades. `x` er midten.
export function placeAxisLabels(items, { min, max, rows = 2, gap = 3 }) {
  /** @type {Array<Array<{ from: number, to: number }>>} */
  const taken = Array.from({ length: rows }, () => []);
  const placed = new Map();
  for (const it of [...items].sort((a, b) => a.priority - b.priority || a.x - b.x)) {
    const cx = Math.min(Math.max(it.x, min + it.w / 2), max - it.w / 2);
    const from = cx - it.w / 2, to = cx + it.w / 2;
    const row = taken.findIndex((r) => r.every((s) => to + gap <= s.from || from >= s.to + gap));
    if (row < 0) continue;
    taken[row].push({ from, to });
    placed.set(it.id, { x: cx, row });
  }
  return placed;
}

// Kort dansk/engelsk dato "12 Jun" fra ordinal (til peak-vindue-labels i skuffen).
export function formatOrdinalShort(ord, monthsLabels) {
  if (ord == null) return "";
  const p = ordinalToParts(Math.round(ord));
  return `${p.day} ${monthsLabels?.[p.monthIndex] ?? ""}`.trim();
}

// Kompakt dato-label for et løb: enkelt dag "12 Aug", eller datospænd for et
// etapeløb "12-15 Aug" (samme måned) / "29 Jul - 2 Aug" (måned-skift). #2519.
//
// HÅRD REGEL (#4312): begge datoer kommer fra ÆGTE etapedatoer, `race.date` og
// `race.dateEnd`, som boardet leverer. Læg ALDRIG et løbsdags-spænd oven i en
// kalenderdato. Det gjorde denne funktion indtil 27/8
// (`endOrd = startOrd + (gameDayEnd - gameDayStart)`) på den antagelse at
// game_day mapper 1:1 til kalenderdage. Det gør den ikke: pakkeren lægger flere
// hele løbsdage inden i hver kalenderdag, og D1 kører 75-103 løbsdage over 27-28
// datoer (docs/CALENDAR_RULES.md §1: "game_day kan ALDRIG udledes af
// scheduled_at"). Kun D4 har 1:1, og det er formentlig derfor fejlen overlevede.
//
// Målt i prod 27/8: 98 af 206 flerdagsløb i S3 fik forkert slutdato. Værst de tre
// Grand Tours: Vueltaens mærkat sagde "16 Sep - 4 Oct" mens løbet slutter 21.
// september og sæsonen slutter 27. Fejlen fandtes også i S1 (157/165) og S2
// (93/189), så 1:1-præmissen har aldrig holdt.
//
// Mangler `dateEnd` (gammelt board-svar, uplanlagt løb), viser vi startdatoen
// alene. Én sand dato er bedre end et opdigtet spænd.
export function formatRaceDateLabel(race, monthsLabels) {
  const startOrd = dateToOrdinal(race?.date);
  if (startOrd == null) return "";
  const endOrd = dateToOrdinal(race?.dateEnd);
  if (endOrd == null || endOrd <= startOrd) return formatOrdinalShort(startOrd, monthsLabels);
  const p1 = ordinalToParts(Math.round(startOrd));
  const p2 = ordinalToParts(Math.round(endOrd));
  const m1 = monthsLabels?.[p1.monthIndex] ?? "";
  if (p1.monthIndex === p2.monthIndex && p1.year === p2.year) return `${p1.day}-${p2.day} ${m1}`.trim();
  const m2 = monthsLabels?.[p2.monthIndex] ?? "";
  return `${p1.day} ${m1} - ${p2.day} ${m2}`.trim();
}

// #3102 etape 3: racesForList + myPeakCountByRace udgik sammen med den
// scannbare løbs-liste (PlannerRaceList, #2568) da plannerens races-fane blev
// nedlagt — se git-historikken hvis PR 2's payback-kobling får brug for dem.

// #2883: find den nærmeste sæson AT NUDGE mod, når manageren står i en tidligere
// sæson (typisk den aktive) og en senere sæson allerede er oprettet. Bruges til
// et proaktivt banner ("Sæson 2 kan planlægges nu") — tre testere rapporterede
// planneren som "låst til aktiv sæson" 25/7, selvom sæson-vælgeren (#2518) reelt
// understøtter et vilkårligt sæsonnummer; roden var lav synlighed/tillid, ikke en
// hård spærring (se PR-beskrivelsen for research). Ren funktion: viewingNumber må
// være null (ingen nudge, boardet er ikke loadet endnu).
export function nextPlannableSeason(availableSeasons, viewingNumber) {
  if (viewingNumber == null) return null;
  const candidates = (availableSeasons || []).filter((s) => s && Number.isFinite(s.number) && s.number > viewingNumber);
  if (!candidates.length) return null;
  return candidates.reduce((a, b) => (a.number < b.number ? a : b));
}

// #3018: hvilket løbs-filter brættet reelt skal tegne med. Når holdets division
// for den valgte sæson ikke er afgjort endnu (divisionPending), findes der ingen
// "mine løb" — boardet markerer intet som isMine, fordi den gamle divisions løb
// IKKE er holdets kommende kalender. Uden denne tvang ville "Mine løb" (default)
// matche nul løb og give præcis den tomme flade testerne kaldte ubrugelig; vi
// viser hele kalenderen på tværs af divisioner i stedet. Ren funktion.
export function effectivePlannerFilter(filter, divisionPending) {
  return divisionPending ? "all" : filter;
}

// #5841: de divisioner boardet har løb i, sorteret (driver Formplans divisionsvælger).
/** @param {any[]|null|undefined} races @returns {number[]} */
export function plannerDivisions(races) {
  return [...new Set((races || []).map((r) => r?.division).filter((d) => Number.isFinite(d)))].sort((a, b) => a - b);
}

// #5841: hvilken division vælgeren starter på. Kommende sæson: holdets nuværende (forventet),
// ellers holdets egen (afledt af isMine). null = alle divisioner (ingen kendt division).
/** @param {any[]|null|undefined} races @param {{ divisionPending?: boolean, expectedDivision?: number|null }} [opts] @returns {number|null} */
export function defaultPlannerDivision(races, { divisionPending = false, expectedDivision = null } = {}) {
  if (divisionPending) return Number.isFinite(expectedDivision) ? expectedDivision : null;
  const own = (races || []).find((r) => r?.isMine && Number.isFinite(r.division));
  return own ? own.division : null;
}

// #5841: løbene Formplans bræt tegner når alle løb vises: kun den valgte division (null = alle),
// og hvert løb én gang. Puljerne i en division kører de samme løb på de samme datoer med de
// samme ruter, så boardet havde én kopi pr. pulje (D2 to gange, D3/D4 fire). Holdets eget løb
// (isMine) vinder; ellers det første (boardet sorterer puljerne efter nummer). Ren funktion.
/** @param {any[]|null|undefined} races @param {{ division?: number|null }} [opts] @returns {any[]} */
export function plannerBoardRaces(races, { division = null } = {}) {
  const keyOf = (r) => [
    r.division ?? "", r.name, r.date || "", r.dateEnd || "", r.stages ?? 1,
    (r.stageProfiles || []).map((s) => `${s.stage}:${s.terrain}:${s.summit ? 1 : 0}`).join("|"),
  ].join("#");
  const byKey = new Map();
  for (const r of races || []) {
    if (!r) continue;
    if (division != null && r.division !== division) continue;
    const key = keyOf(r);
    const prev = byKey.get(key);
    if (!prev || (r.isMine && !prev.isMine)) byKey.set(key, r);
  }
  return [...byKey.values()];
}

// Trænings-status-chip: farve + redundant ikon-glyf (ikke kun farve — a11y §5.4).
export function statusMeta(status) {
  switch (status) {
    // #6690: `icon` er en nøgle ("check"/"down") som MasterCanvas/MobileLanes
    // tegner som stroke-ikon; `glyph` bruges kun til den neutrale prik.
    case "on_track": return { key: "onTrack", icon: "check", glyph: null, tone: "good" };
    case "at_risk": return { key: "atRisk", icon: "down", glyph: null, tone: "warn" };
    default: return { key: "pending", icon: null, glyph: "•", tone: "muted" };
  }
}

// Hele navnet: ingen forkortelser i spillet (#8419).
export function riderFullName(rider) {
  return `${rider?.firstname ?? ""} ${rider?.lastname ?? ""}`.trim();
}

/** Navnet i formplanens venstre kolonne: op til `max` tegn på én linje, ellers delt så jævnt som muligt på to. Aldrig afkortet. */
export function railNameLines(name, max = 22) {
  if (name.length <= max) return [name];
  let cut = -1;
  let shortest = Infinity;
  for (let i = name.indexOf(" "); i !== -1; i = name.indexOf(" ", i + 1)) {
    const longest = Math.max(i, name.length - i - 1);
    if (longest < shortest) { cut = i; shortest = longest; }
  }
  return cut === -1 ? [name] : [name.slice(0, cut), name.slice(cut + 1)];
}

/**
 * Navnets linjer og skriftstørrelse i formplanens venstre kolonne, så det aldrig løber ind under ratingen: først én
 * eller to linjer i normal størrelse, ellers `small`, delt ved mellemrum og bindestreg og kun midt i et ord (med
 * bindestreg), der er bredere end feltet. Skriften bliver aldrig mindre end `small`. `measure` giver bredden i den normale størrelse.
 */
export function railName(name, measure, room, size = 13.5, small = 12) {
  const lines = railNameLines(name, measure(name) <= room ? undefined : 0);
  if (lines.every((line) => measure(line) <= room)) return { lines, size };
  const fits = (text) => (measure(text.trimEnd()) * small) / size <= room;
  const packed = [""];
  for (const part of name.match(/[^\s-]+(?:-|\s+)?|[\s-]+/g) ?? []) {
    if (fits(packed.at(-1) + part)) { packed[packed.length - 1] += part; continue; }
    if (fits(part)) { packed.push(part); continue; }
    const chars = [...part];
    chars.forEach((char, i) => {
      // Midt i et ord slutter linjen med en bindestreg, så der er plads til den på alle linjer undtagen den sidste.
      const last = i === chars.length - 1;
      if (fits(packed.at(-1) + char + (last ? "" : "-"))) { packed[packed.length - 1] += char; return; }
      if (i > 0) packed[packed.length - 1] += "-";
      packed.push(char);
    });
  }
  return { lines: packed.map((line) => line.trimEnd()).filter(Boolean), size: small };
}
