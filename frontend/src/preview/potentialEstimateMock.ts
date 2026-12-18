// #7686 · Preview af Udvikling 2.0 tal + ord, uden at backendens trin 4 skal være
// tændt. Visningen er on i browseren som i prod (spor 9, 5/12); ?potentialEstimate=off
// slår den fra (huskes i localStorage). Uden browser (Node: Playwright-fixtures og
// enhedstests) er den off, så fixtures og snapshots er uændrede. ?potentialState=unsure|fair|sure|learning|unscouted
// viser den tilstand på alle ryttere, =mix går tilbage til blandingen.
// #8878: =full er fuldt scoutet, =faded er fuldt scoutet med et ord, der siden er faldet.
//
// Svarene følger kontrakten: tændt = `potentialView`, og lo/hi/prog/ceil/loft og
// prognosen er fjernet, så et preview ikke kan se rigtigt ud på gamle felter.
// Alle tal er opdigtede illustrationer.
// #8523: egne ryttere får desuden den samlede prognose (prognosisView), og den
// gamle kurve mod skønnet (estimateLine) er væk som i backend.

import type { Certainty, PotentialView, PotentialViewShown, PrognosisView } from "../lib/potentialEstimateDisplay";
import { RIDERS, TEST_TEAM } from "./seedData.js";
import { PREVIEW_YOUTH_RIDERS } from "./youthSquadsMock.ts";

type SeedEstimate = { level?: number; role?: string | null; now?: number | null };
type SeedReport = { maxLevel: number; scout?: unknown; primaryKey?: string; types?: { key: string; now: number; progLo: number; progHi: number }[] };
type SeedProjection = { level: number; maxLevel: number; own: boolean; now: number; primaryKey: string };

const KEY = "cz_mock_potential_estimate";
const STATE_KEY = "cz_mock_potential_state";

export function previewPotentialEstimateEnabled(): boolean {
  try {
    const param = new URLSearchParams(window.location.search).get("potentialEstimate");
    if (param === "on") localStorage.setItem(KEY, "1");
    if (param === "off") localStorage.setItem(KEY, "0");
    return localStorage.getItem(KEY) !== "0"; // on som i prod; ?potentialEstimate=off slukker
  } catch {
    return false;
  }
}

// Læses ved indlæsning, så parameteren virker på enhver side, også en der straks
// omdirigerer og derfor aldrig når at spørge mocken.
previewPotentialEstimateEnabled();

function forcedState(): string | null {
  try {
    const param = new URLSearchParams(window.location.search).get("potentialState");
    if (param === "mix") localStorage.removeItem(STATE_KEY);
    else if (param) localStorage.setItem(STATE_KEY, param);
    return localStorage.getItem(STATE_KEY);
  } catch {
    return null;
  }
}
forcedState();

// #8024 · ?boughtKnowledge=on viser egne ryttere som med kontakten
// bought_keeps_knowledge_8024 tændt (huskes i localStorage; =off slukker igen).
const BOUGHT_KEY = "cz_mock_bought_knowledge";
export function previewOwnRidersLearnOnly(): boolean {
  try {
    const param = new URLSearchParams(window.location.search).get("boughtKnowledge");
    if (param === "on") localStorage.setItem(BOUGHT_KEY, "1");
    if (param === "off") localStorage.removeItem(BOUGHT_KEY);
    return localStorage.getItem(BOUGHT_KEY) === "1";
  } catch {
    return false;
  }
}
previewOwnRidersLearnOnly();

const shown = (value: number, certainty: Certainty): PotentialViewShown => ({
  hidden: false, value, certainty, previousValue: null, previousCertainty: null, changedAt: null,
});

const LEARNING: PotentialView = { hidden: true, reason: "learning", trainings: 3, trainingsNeeded: 5 };
const UNSCOUTED: PotentialView = { hidden: true, reason: "unscouted" };
const AI_TEAM: PotentialView = { hidden: true, reason: "aiTeam" };

// Fast rækkefølge, så hver tabel viser alle fire tilstande uden at ramme samme
// rytter forskelligt fra flade til flade (H5: samme tal overalt).
const STATES: PotentialView[] = [shown(74, "unsure"), shown(61, "fair"), shown(68, "sure"), LEARNING, UNSCOUTED];

const FIXED: Record<string, PotentialViewShown> = {
  "rider-1": shown(46, "sure"),
  "rider-2": shown(58, "unsure"),
  // #8543: akademiets tre kandidater viser alle tre sikkerhedsord.
  "prospect-1": shown(58, "unsure"),
  "prospect-2": shown(52, "fair"),
  "prospect-3": shown(46, "sure"),
};

const FORCED: Record<string, PotentialView> = {
  unsure: shown(58, "unsure"),
  fair: shown(52, "fair"),
  sure: shown(46, "sure"),
  learning: LEARNING,
  unscouted: UNSCOUTED,
  aiTeam: AI_TEAM,
  full: shown(61, "sure"),
  faded: shown(61, "fair"),
};

// #8878: de tilstande, hvor holdet har taget alle kig på andres ryttere.
const FULL_LEVEL = 3;
const fullyScouted = () => ["full", "faded"].includes(forcedState() ?? "");
// Som backend: feltet er kun med, når ordet er faldet, og aldrig på egne ryttere.
const rescoutableFor = (own: boolean) => (!own && forcedState() === "faded" ? { rescoutable: true } : {});

function hash(id: string): number {
  let sum = 0;
  for (const char of String(id)) sum = (sum * 31 + char.charCodeAt(0)) % 9973;
  return sum;
}

function viewFor(id: string): PotentialView {
  return FORCED[forcedState() ?? ""] ?? FIXED[id] ?? STATES[hash(id) % STATES.length];
}

// #8544: U23- og juniorrytterne er ogsaa egne ryttere, saa trup-listen viser prognosen.
const OWN_IDS = new Set([
  ...(RIDERS as Array<{ id: string; team_id?: string | null }>)
    .filter((rider) => rider.team_id === TEST_TEAM.id).map((rider) => rider.id),
  ...(PREVIEW_YOUTH_RIDERS as Array<{ id: string }>).map((rider) => rider.id),
]);

// Opdigtet prognose: lidt under skønnet, så tallet ikke ligner skønnet selv.
const PAST_PEAK_VALUE = 27;

// ?prognosis=pending viser en nykøbt rytter, ?prognosis=untrained en uden træningsdage (#9230).
// ?prognosis=typesPending viser det store tal uden typeliste, som lige efter skiftet (#9230).
// ?prognosisHorizon=year viser ryttere forbi toppen: alle tal er niveauet næste sæson (#9230).
function prognosisFor(view: PotentialView): PrognosisView {
  if (view.hidden) return { hidden: true, reason: "noEstimate" };
  if (previewParam("prognosis") === "pending") return { hidden: true, reason: "pending" };
  if (previewParam("prognosis") === "untrained") return { hidden: false, value: Math.max(0, view.value - 4), basis: "trend", learning: true, untrained: true };
  // Forbi toppen falder niveauet: lidt under seedets primære niveau i dag.
  if (yearHorizon()) return { hidden: false, value: PAST_PEAK_VALUE, basis: "trend", horizon: "year" };
  return { hidden: false, value: Math.max(0, view.value - 4), basis: "trend" };
}

function previewParam(name: string): string | null {
  try {
    return new URLSearchParams(window.location.search).get(name);
  } catch {
    return null; // Node (fixtures og enhedstests) har intet vindue.
  }
}

function yearHorizon(): boolean {
  return previewParam("prognosisHorizon") === "year";
}

// #9065: som i prod (buildEstimatesFromViews) bærer estimatet intet niveau; det står
// i /scouting/me's `levels` (previewScoutLevels nedenfor).
export function previewEstimate(id: string, seed?: SeedEstimate) {
  const view = viewFor(id);
  return {
    role: seed?.role ?? null,
    now: seed?.now ?? null,
    potentialView: view,
    ...rescoutableFor(OWN_IDS.has(id)),
    ...(OWN_IDS.has(id) ? { prognosisView: prognosisFor(view) } : {}),
  };
}

// #9065: scout-niveauet pr. fremmed rytter med synligt skøn, som /scouting/me sender
// det i prod. Egne ryttere og skjulte skøn står ikke i listen (niveau 0).
export function previewScoutLevels(seeds: Record<string, SeedEstimate> = {}): Record<string, number> {
  const levels: Record<string, number> = {};
  for (const rider of RIDERS as Array<{ id: string }>) {
    if (OWN_IDS.has(rider.id) || viewFor(rider.id).hidden) continue;
    levels[rider.id] = fullyScouted() ? FULL_LEVEL : seeds[rider.id]?.level || 1;
  }
  return levels;
}

// GET /academy/me: truppen er altid egne ryttere og får skøn + prognose; den gamle
// kendskabsmodel (prognosis) fjernes som i backend.
export function previewAcademy<T extends {
  roster?: Array<Record<string, unknown> & { id: string }>;
  intake?: Array<Record<string, unknown> & { riderId: string }>;
}>(academy: T): T {
  return {
    ...academy,
    // #8543: kandidaterne får tal + ord, og intervallet og stjerne-skønnet er væk som i backend.
    intake: (academy.intake ?? []).map((item) => ({
      ...item, is_serious: false, potentialEstimate: null, potentialBand: null, potentialView: viewFor(item.riderId),
    })),
    roster: (academy.roster ?? []).map((rider) => {
      // Egne talenter er aldrig uscoutede: uden skøn læres de stadig.
      const raw = viewFor(rider.id);
      const view = raw.hidden && raw.reason !== "learning" ? LEARNING : raw;
      const { prognosis: _legacy, ...rest } = rider;
      return { ...rest, potentialView: view, prognosisView: prognosisFor(view) };
    }),
  };
}

export function previewReport(id: string, seed: SeedReport, own: boolean) {
  const view = viewFor(id);
  const prognosis = own ? prognosisFor(view) : null;
  // #6110 (ejer 23/11): prognosen pr. ryttertype står under skønnet igen, ét tal pr. type
  // som serveren sender; bånd, loft og alias er ikke med. Opdigtet: den primære type får den
  // samlede prognose for egne ryttere, de andre midten af frøets bånd. #9230: som i prod er
  // ingen type over det store tal.
  // En nykøbt rytter uden beregnet række har ingen liste endnu, som i prod.
  const pending = prognosis?.hidden === true && prognosis.reason === "pending";
  const typesPending = own && previewParam("prognosis") === "typesPending";
  const types = !view.hidden && !pending && !typesPending && seed.types?.length
    ? seed.types.map(({ key, now, progLo, progHi }) => {
      const mid = Math.round((progLo + progHi) / 2);
      if (!prognosis || prognosis.hidden) return { key, now, prog: Math.max(now, mid) };
      if (key === seed.primaryKey) return { key, now, prog: prognosis.value };
      const level = prognosis.horizon === "year" ? now - 2 : Math.max(now, mid);
      return { key, now, prog: Math.min(prognosis.value, level) };
    })
    : null;
  return {
    ...(typesPending ? { typesPending } : {}),
    ...(types ? { primaryKey: seed.primaryKey ?? null, types } : {}),
    level: view.hidden ? 0 : own || fullyScouted() ? seed.maxLevel : 1,
    maxLevel: seed.maxLevel,
    own,
    looks: view.hidden ? 0 : fullyScouted() ? FULL_LEVEL : 1,
    scout: seed.scout,
    potentialView: view,
    ...rescoutableFor(own),
    ...(prognosis ? { prognosisView: prognosis } : {}),
  };
}

export function previewProjection(id: string, seed: SeedProjection) {
  const view = viewFor(id);
  const prognosis = seed.own ? { prognosisView: prognosisFor(view) } : {};
  if (view.hidden) {
    return { level: 0, maxLevel: seed.maxLevel, own: seed.own, potentialView: view, ...prognosis };
  }
  return {
    level: seed.level,
    maxLevel: seed.maxLevel,
    own: seed.own,
    now: seed.now,
    primaryKey: seed.primaryKey,
    potentialView: view,
    ...prognosis,
  };
}
