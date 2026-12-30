// #6570 · Loebshistorien paa etapeside 2.0 (spor 2): ren logik, ingen React.
//
// KILDE: kun loebslog-kontrakten fra #6632
// (docs/superpowers/specs/2026-10-14-race-story-contract.md) - `story` fra
// GET /api/races/:raceId/timeline?stage=N&story=1 - plus etapens resultat
// (navne, placeringer) og dine egne ryttere. Intet her opdigter et sted, en tid
// eller et hul: kan noget ikke laeses i historien, udelades det.
//
// Indhold:
//   - curateMoments:    ~50 oejeblikke pr. etape -> hoejst ca. 8 linjer
//   - splitRows:        mellemtider pr. top/spurt/maal + din bedste rytters hul
//   - buildReport:      3-5 saetninger, deterministisk, fra linjerne + resultatet
//   - groupMembersAt:   hvem kører i hvilken gruppe ved et km (replay-navne)
//   - finaleData/…:     "Final 5 km"-grafikkens tidsmodel og gruppevalg
import { leaderKmAt as leaderKmAtJs, replayFrames as replayFramesJs, checkpointGapForRider as checkpointGapJs, riderOutBy as riderOutByJs, ridersBehindField as ridersBehindFieldJs, orderMergeChains as orderMergeChainsJs } from "../../../../../backend/lib/raceStory.js";
import { withNarrativeCauses, isTimeTrialNarrative, type NarrativeEvent } from "../../../../../backend/lib/engine/v4/mechanics/narrativeCauses6469.ts";
import { collectRiderIds, describeEvent } from "../../../lib/stageTimelineFilm.js";
import { classificationRowsForStage } from "../../../lib/raceStageClassifications.js";
import { buildOwnTimeLoss, type TimeLossEntry, type TimelineEvent } from "../../../lib/stageSplitTimes.ts";
import { lossEntriesWithFilmKm, type SpanTimelineEvent } from "../../../lib/stageTimelineKmSpan.ts";
import type { ResultRow, RoleRider } from "./stagePageV2Model.ts";
import { labelStoryLine, morningFromStory } from "../../../lib/breakawayLabels6299.ts"; // #6299

// ── Kontraktens former (spec §3) ───────────────────────────────────────────

export interface StoryMoment {
  type: string;
  key: string;
  km: number;
  km_span?: { from: number; to: number };
  recorded_km?: number;
  race_time_s: number | null;
  time_source?: "event" | "leader_line" | null;
  importance: "key" | "detail";
  /** Kun fra v6OwnTimeStory (#6350): ryttere i et split, som foerst blev hentet dér og da. */
  caught?: CaughtLater[];
  data: Record<string, unknown>;
}

/** Ryttere, der foerst blev hentet af gruppen paa stedet og derefter sat af den. time: hentningens; null = ukendt. */
export interface CaughtLater { km: number; time: number | null; rider_ids: string[] }

export interface GroupAt {
  group_id: string;
  rider_ids: string[];
  size: number | null;
  includes_rest: boolean;
  members_inferred?: boolean;
  gap_s: number;
  time_s?: number | null;
  gap_source?: "reported" | "carried" | "front" | "result";
}

export interface StoryCheckpoint {
  kind: "climb" | "sprint" | "finish";
  km: number;
  name: string | null;
  category: string | null;
  top: Array<{ rider_id: string; points?: number; bonus_seconds?: number }>;
  leader_time_s: number | null;
  leader_group_id: string | null;
  leader_rider_ids: string[];
  groups: GroupAt[];
  groups_from_km: number | null;
  interpolated: boolean;
  out_rider_ids: string[];
  pending_rider_ids: string[];
}

export interface StorySnapshot { km: number; leader_time_s: number | null; groups: GroupAt[]; out_rider_ids: string[]; pending_rider_ids: string[] }

export interface GroupSpan {
  group_id: string;
  from_km: number;
  to_km: number | null;
  source_group_id: string | null;
  into_group_id: string | null;
  rider_ids: string[];
  /** #6350: ryttere der først kom med senere (sen halvdel af et split). */
  late_joins?: Array<{ km: number; rider_ids: string[] }>;
}

export interface RaceStory {
  version: number;
  timeline_version: number | null;
  distance_km: number | null;
  field_count: number | null;
  precise_times: boolean;
  time_trial: boolean;
  leader_line: Array<{ km: number; time: number }>;
  moments: StoryMoment[];
  checkpoints: StoryCheckpoint[];
  snapshots: StorySnapshot[];
  group_spans: GroupSpan[];
  breakaway: { morning_rider_ids: string[]; outcomes: Record<string, "caught" | "dropped" | "survived" | null> } | null;
}

export interface FrameGroup { group_id: string; size: number | null; includes_rest: boolean; gap_s: number; km_behind: number | null }
export interface ReplayFrame { km: number; leader_time_s: number | null; groups: FrameGroup[] }
export interface RiderGap { group_id: string; gap_s: number; time_s: number | null; in_front: boolean; via_rest: boolean }

/** Kontraktens egne funktioner (backend/lib/raceStory.js), typet her. */
export const replayFrames = replayFramesJs as unknown as (story: RaceStory, opts?: { finaleKm?: number; stepKm?: number }) => ReplayFrame[];
export const checkpointGapForRider = checkpointGapJs as unknown as (checkpoint: StoryCheckpoint, riderId: string) => RiderGap | null;
const riderOutBy = riderOutByJs as unknown as (story: RaceStory, a: StorySnapshot) => (riderId: string, km: number) => boolean;
const ridersBehindField = ridersBehindFieldJs as unknown as (rows: Array<{ rider_id: string; gap_s: number | null }>, riderIds: Iterable<string>) => string[];

/** Overgangene i den orden, de kan spilles af: en gruppe går først op i en anden, når alle er nået frem til den. */
const orderMergeChains = orderMergeChainsJs as unknown as <T extends { km: number; order: number; span: GroupSpan }>(transitions: T[]) => T[];

/** Kun et svar der ligner kontrakten bruges; alt andet = ingen historie. */
export function asStory(value: unknown): RaceStory | null {
  if (!value || typeof value !== "object") return null;
  const s = value as Partial<RaceStory>;
  if (s.version !== 1 || !Array.isArray(s.moments) || !Array.isArray(s.checkpoints) || !Array.isArray(s.snapshots)) return null;
  return s as RaceStory;
}

// ── Holdet: navne, dine ryttere, placeringer ───────────────────────────────

export interface Cast {
  nameOf: (id: string) => string | null;
  mine: Set<string>;
  rankOf: (id: string) => number | null;
  /** Etapens maalresultat i placeringsorden (endagsloeb: gc-raekkerne). */
  finishers: Array<{ riderId: string; rank: number; gap: string | null }>;
}

function surname(r: ResultRow): string {
  const last = r.rider?.lastname?.trim();
  if (last) return last;
  const parts = String(r.rider_name ?? "").trim().split(/\s+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

function surnameOf(full: string | null | undefined): string {
  const parts = String(full ?? "").trim().split(/\s+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

export function castFrom(results: ResultRow[], roles: RoleRider[], stageNumber: number, myTeamId: string | null): Cast {
  const names = new Map<string, string>();
  const mine = new Set<string>();
  for (const r of results || []) {
    if (!r.rider_id) continue;
    const n = surname(r);
    if (n && !names.has(String(r.rider_id))) names.set(String(r.rider_id), n);
    const team = r.team_id ?? r.rider?.team?.id ?? null;
    if (myTeamId != null && team != null && String(team) === String(myTeamId)) mine.add(String(r.rider_id));
  }
  for (const r of roles || []) {
    mine.add(String(r.rider_id));
    const n = surnameOf(r.name);
    if (n && !names.has(String(r.rider_id))) names.set(String(r.rider_id), n);
  }
  let rows = classificationRowsForStage(results, stageNumber, "stage") as ResultRow[];
  if (!rows.length && stageNumber === 1) rows = classificationRowsForStage(results, stageNumber, "gc") as ResultRow[];
  const finishers = rows
    .filter((r) => r.rider_id && r.rank != null && Number.isFinite(Number(r.rank)))
    .map((r) => ({ riderId: String(r.rider_id), rank: Number(r.rank), gap: r.finish_time ?? null }))
    .sort((a, b) => a.rank - b.rank);
  const rank = new Map(finishers.map((f) => [f.riderId, f.rank]));
  return {
    nameOf: (id) => names.get(id) ?? null,
    mine,
    rankOf: (id) => rank.get(id) ?? null,
    finishers,
  };
}

/** Rytterne med et kendt navn, bedst placerede foerst. */
export function knownByRank(ids: readonly string[], cast: Pick<Cast, "nameOf"> & Partial<Pick<Cast, "rankOf">>): string[] {
  const known = [...new Set(ids)].filter((id) => cast.nameOf(id));
  return known.sort((a, b) => (cast.rankOf?.(a) ?? 9999) - (cast.rankOf?.(b) ?? 9999) || String(cast.nameOf(a)).localeCompare(String(cast.nameOf(b))));
}

/**
 * "Rojas, Marchetti +3" - bedst placerede foerst, kun kendte navne. `total`
 * er gruppens stoerrelse naar den er stoerre end de navngivne (resten).
 */
export function namesList(ids: string[], cast: Cast, max = 2, total: number | null = null): string {
  const shown = knownByRank(ids, cast).slice(0, max).map((id) => cast.nameOf(id) as string);
  const more = Math.max(ids.length, total ?? 0) - shown.length;
  if (!shown.length) return "";
  return more > 0 ? `${shown.join(", ")} +${more}` : shown.join(", ");
}

/** Under dette antal er en gruppe ikke "feltet", men en gruppe der navngives. */
export const PELOTON_MIN_SIZE = 10;

/**
 * #7704: "Feltet" er den stoerste gruppe paa vejen, samme regel som mellemtiderne
 * (stageSplitTimes.ts). Resten (`includes_rest`) er kun motorens startgruppe: naar
 * feltet saa falder fra hinanden bagfra, kan den vaere en lille gruppe foran en meget
 * stoerre. Et udbrud er aldrig feltet, medmindre resten er gaaet op i det (#7388).
 * Uden field_count kendes restens stoerrelse ikke, og saa er den det bedste bud.
 * Ved lige stoerrelse vinder gruppen foran. null = ingen gruppe er stor nok.
 */
export function mainGroupId(groups: ReadonlyArray<Pick<FrameGroup, "group_id" | "size" | "includes_rest" | "gap_s">>): string | null {
  const rest = groups.find((g) => g.includes_rest);
  if (rest && rest.size == null) return rest.group_id;
  let main: (typeof groups)[number] | null = null;
  for (const g of groups) {
    if (g.size == null || g.size < PELOTON_MIN_SIZE) continue;
    if (g.group_id.startsWith("breakaway") && !g.includes_rest) continue;
    if (!main || g.size > (main.size as number) || (g.size === main.size && g.gap_s < main.gap_s)) main = g;
  }
  return main?.group_id ?? null;
}

/** Referatets hul-linje: "feltet" kun om hovedgruppen ved tjekpunktet, ellers "jagten". */
function gapLineGroup(story: RaceStory, m: StoryMoment): "rest" | "chase" {
  const snapshot = gapSnapshot(story, m);
  const isMain = snapshot ? mainGroupId(snapshot.groups) === m.data.group_id : m.data.includes_rest === true;
  return isMain ? "rest" : "chase";
}

function gapSnapshot(story: RaceStory, m: StoryMoment): RaceStory["snapshots"][number] | undefined {
  const km = m.recorded_km ?? m.km;
  // Det NAERMESTE snapshot, ikke det foerste: ved stregen ligger der ogsaa et lige foer (#7900),
  // og margenen alene kan ikke skelne dem (flydende tal). Ved uafgjort vinder det senere.
  let snapshot: RaceStory["snapshots"][number] | undefined;
  for (const s of story.snapshots) {
    const d = Math.abs(s.km - km);
    if (d < 0.01 && (!snapshot || d <= Math.abs(snapshot.km - km))) snapshot = s;
  }
  return snapshot;
}

/**
 * #8377: hul-linjen maaler fronten mod den foerste gruppe bagved. Kun er fronten
 * udbruddet (og ikke et felt der foerer, eller et udbrud der allerede er hentet),
 * hedder den udbruddet; ellers "gruppen forrest".
 */
function gapFront(story: RaceStory, m: StoryMoment): "break" | "lead" {
  const morning = story.breakaway ? new Set(story.breakaway.morning_rider_ids) : null;
  const snapshot = gapSnapshot(story, m);
  if (!morning || !snapshot) return "lead";
  const frontIds = new Set(strs(m.data.front_group_ids));
  const front = snapshot.groups.filter((g) => (frontIds.size ? frontIds.has(g.group_id) : g.gap_s === 0) && !g.includes_rest);
  const isBreak = front.some((g) => g.group_id.startsWith("breakaway") && (!g.rider_ids.length || g.rider_ids.some((id) => morning.has(id))));
  return isBreak ? "break" : "lead";
}

/** Din bedste rytter i etapen: bedste placering, ellers den foerste i historien. */
export function myBestRider(story: RaceStory, cast: Cast): string | null {
  const ranked = [...cast.mine].filter((id) => cast.rankOf(id) != null).sort((a, b) => (cast.rankOf(a) as number) - (cast.rankOf(b) as number));
  if (ranked.length) return ranked[0];
  const finish = story.checkpoints.find((c) => c.kind === "finish");
  for (const id of cast.mine) if (finish && checkpointGapForRider(finish, id)) return id;
  return null;
}

// ── Tider og km ────────────────────────────────────────────────────────────

/** Race-tid "4:41:12" (eller "41:12"). */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`;
}

/** Hul "0:24" / "1:10" / "1:02:10" (uden fortegn). */
export function formatGapPlain(seconds: number): string {
  return formatClock(seconds);
}

/** km paa en decimal naar det ikke er et helt tal: "76.6", "84". */
export function kmValue(km: number): number {
  return Math.round(km * 10) / 10;
}

// ── 1. "How it unfolded": kuratering ───────────────────────────────────────

export type LineKind =
  | "formed" | "caught" | "survived" | "attack" | "incident" | "climb" | "gap"
  | "split" | "dropped" | "joined" | "gcLead" | "crack" | "finish";

/** of: de haendelser forklaringen hoerer til (#6350), saa den foelger sine egne dele af en samlet linje. */
export interface StoryNarrative { key: string; params: Record<string, unknown>; of?: { km: number; riderIds: string[] }[] }
export interface StoryNarrativeContext {
  profileType?: string | null;
  /** #7965: etapeprofilens stigninger, saa et angreb paa sidste stigning faar sin fod. */
  climbs?: readonly { crest_km?: number | string | null; length_km?: number | string | null }[] | null;
  events: readonly NarrativeEvent[];
  /** #7717: hvornaar etapen koerte (loebsloggens created_at). */
  ranAt?: string | null;
  effortByRider?: { get(id: string): unknown } | null;
  teamNameById?: ReadonlyMap<string, string>;
}

export interface StoryLine {
  id: string;
  kind: LineKind;
  /** Recorded explanations belong to this selected moment; they do not replace other moments. */
  narratives?: StoryNarrative[];
  km: number;
  /** Slut-km naar linjen daekker et stykke vej (km-spaend eller sammenlagte linjer). */
  kmTo: number | null;
  /** true = loggen kender ikke det praecise sted (kontraktens km_span). */
  span: boolean;
  /** Race-tid fra loggen; null = loggen kender den ikke (vises ikke). */
  time: number | null;
  count: number;
  riderIds: string[];
  mineIds: string[];
  priority: number;
  data: Record<string, string | number | boolean | null>;
  /** #6350: gruppen og den tid loggen selv skrev for haendelsen (null = kun foererens tid paa stedet). */
  log?: { time: number | null; groupId: string | null; caught?: CaughtLater[] };
  /** #6350: de enkelte haendelser, en samlet linje bestaar af. */
  parts?: StoryLine[];
}

/** Hoejst saa mange linjer (ejer 15/10: "vis hoejst ca. 8"). */
export const MAX_STORY_LINES = 8;
/** Splits/samlinger/indhentninger inden for dette vindue bliver een linje. */
export const CLUSTER_KM = 2;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function riderIdsOf(m: StoryMoment): string[] {
  const many = strs(m.data.rider_ids);
  if (many.length) return many;
  return typeof m.data.rider_id === "string" ? [m.data.rider_id] : [];
}

function baseLine(m: StoryMoment, kind: LineKind, priority: number, cast: Cast, data: StoryLine["data"] = {}): StoryLine {
  const riderIds = riderIdsOf(m);
  return {
    id: `${kind}-${m.km}-${m.type}`,
    kind,
    km: m.km,
    kmTo: m.km_span ? m.km_span.to : null,
    span: Boolean(m.km_span),
    time: m.km_span ? null : m.race_time_s,
    count: riderIds.length,
    riderIds,
    mineIds: riderIds.filter((id) => cast.mine.has(id)),
    priority,
    data,
    log: {
      time: m.time_source === "event" ? m.race_time_s : null, groupId: typeof m.data.group_id === "string" ? m.data.group_id : null,
      ...(m.caught ? { caught: m.caught } : {}),
    },
  };
}

/** En klynge strækker sig aldrig over mere end dette (km). */
export const CLUSTER_MAX_SPAN_KM = 5;

/**
 * Saml linjer af samme slags: hver ny linje inden for CLUSTER_KM af klyngens
 * seneste linje (og hoejst CLUSTER_MAX_SPAN_KM fra dens start) bliver en del af den.
 */
function cluster(lines: StoryLine[], kind: LineKind, priority: number): StoryLine[] {
  const sorted = [...lines].sort((a, b) => a.km - b.km);
  const out: StoryLine[] = [];
  for (const line of sorted) {
    // #6299: morgenudbruddet og "gruppen foran" klynges aldrig sammen (data.ahead).
    const ahead = line.data.ahead === true;
    let last: StoryLine | undefined;
    for (let i = out.length - 1; i >= 0; i--) if ((out[i].data.ahead === true) === ahead) { last = out[i]; break; }
    const lastKm = last ? Math.max(last.km, last.kmTo ?? last.km) : 0;
    if (last && line.km - lastKm <= CLUSTER_KM && line.km - last.km <= CLUSTER_MAX_SPAN_KM) {
      const ids = [...new Set([...last.riderIds, ...line.riderIds])];
      const end = Math.max(last.kmTo ?? last.km, line.kmTo ?? line.km);
      // #8377: linjen vises paa slut-km, saa tiden hoerer til det sidste punkt i klyngen, ikke det foerste.
      if ((line.kmTo ?? line.km) >= (last.kmTo ?? last.km)) last.time = line.span ? null : line.time;
      last.kmTo = end > last.km ? end : null;
      last.span = last.span || line.span;
      last.count += 1;
      last.riderIds = ids;
      last.mineIds = [...new Set([...last.mineIds, ...line.mineIds])];
      last.data.riders = ids.length;
      last.parts?.push(line);
      continue;
    }
    out.push({ ...line, kind, priority, id: `${kind}-${line.km}`, count: 1, data: { ...line.data, riders: line.riderIds.length }, parts: [line] });
  }
  return out;
}

/**
 * Etapens ~50 oejeblikke -> hoejst MAX_STORY_LINES linjer i km-orden.
 * Prioritet (lavt tal = vigtigst): maal 0, udbrud dannet / indhentet / holder
 * hjem 1, angreb med ryttere 2, uheld med tidstab, store toppe, ny foerer og
 * en favorit der knaekker 3, hul der vokser/skrumper mellem front og foerste
 * jagt samt splits 4, samlinger 6. Linjer med dine ryttere rykker et trin op.
 * Samme prioritet: stoerst foerst (grupper, hul), saa senest i etapen.
 */
export function isTimeTrialStory(story: RaceStory, profileType: unknown, events: readonly NarrativeEvent[] = []): boolean {
  return story.time_trial || isTimeTrialNarrative(events, profileType);
}

/** #6469: use the film derivation and approved copy, only beside a selected recorded outcome. */
function attachNarratives(lines: StoryLine[], story: RaceStory, cast: Cast, context: StoryNarrativeContext | null): StoryLine[] {
  if (!context || isTimeTrialStory(story, context.profileType, context.events) || !lines.length) return lines;
  const names = new Map<string, string>();
  for (const id of collectRiderIds(context.events)) {
    const name = cast.nameOf(String(id));
    if (name) names.set(String(id), name);
  }
  const extra = new Map<string, StoryNarrative[]>();
  let parent: NarrativeEvent = null;
  for (const event of withNarrativeCauses(context.events, { ownRiderIds: cast.mine, effortByRider: context.effortByRider, profileType: context.profileType })) {
    if (event?.type !== "breakaway_cause" && event?.type !== "order_impact") { parent = event; continue; }
    const kind = parent?.type === "breakaway_caught" ? "caught" : parent?.type === "breakaway_survived" ? "survived" : parent?.type === "finish" ? "finish" : null;
    if (!kind) continue;
    const at = num(parent?.params?.exact_km) ?? num(parent?.km);
    if (at === null) continue;
    const riders = strs(parent?.params?.rider_ids);
    const matches = lines.filter(line => line.kind === kind && at >= line.km - 1e-6 && at <= (line.kmTo ?? line.km) + 1e-6
      && (kind === "finish" || (riders.length > 0 && riders.every(id => line.riderIds.includes(id)))));
    // Ambiguous or unselected outcomes get no explanation; never move it to another row.
    if (matches.length !== 1) continue;
    const description = describeEvent(event, { riderNameById: names, teamNameById: context.teamNameById });
    if (!description) continue;
    const id = matches[0].id;
    // Et udbrud, der hentes i flere dele, er én linje; delenes ens forklaring står der kun én gang.
    const told = extra.get(id) ?? [];
    const same = JSON.stringify([description.key, description.params]);
    const before = told.find((one) => JSON.stringify([one.key, one.params]) === same);
    if (before) before.of?.push({ km: at, riderIds: riders });
    else extra.set(id, [...told, { ...description, of: [{ km: at, riderIds: riders }] }]);
  }
  return lines.map(line => extra.has(line.id) ? { ...line, narratives: extra.get(line.id) } : line);
}
export function curateMoments(story: RaceStory, cast: Cast, max = MAX_STORY_LINES, narrative: StoryNarrativeContext | null = null): StoryLine[] {
  if (isTimeTrialStory(story, narrative?.profileType, narrative?.events)) return [];
  const single: StoryLine[] = [];
  const caught: StoryLine[] = [];
  const splits: StoryLine[] = [];
  const joins: StoryLine[] = [];
  const dropped: StoryLine[] = [];
  const finishKm = story.distance_km ?? Math.max(0, ...story.moments.map((m) => m.km));
  const sprint = story.moments.find((m) => m.type === "sprint_decided");
  const morning = morningFromStory(story); // #6299: kun udbruddet hedder udbrud

  for (const m of story.moments) {
    switch (m.key) {
      case "story.breakaway_formed":
        single.push(labelStoryLine(baseLine(m, "formed", 1, cast), morning));
        break;
      case "story.breakaway_caught":
        caught.push(labelStoryLine(baseLine(m, "caught", 1, cast), morning));
        break;
      case "story.breakaway_survived":
        single.push(labelStoryLine(baseLine(m, "survived", 1, cast), morning));
        break;
      case "story.finale_attack":
        single.push(baseLine(m, "attack", 2, cast, { gain: num(m.data.gained_seconds) }));
        break;
      case "story.gc_change": {
        const id = typeof m.data.new_leader_id === "string" ? m.data.new_leader_id : null;
        if (!id) break;
        const line = baseLine(m, "gcLead", 3, cast);
        line.riderIds = [id];
        line.mineIds = cast.mine.has(id) ? [id] : [];
        line.count = 1;
        single.push(line);
        break;
      }
      case "story.incident": {
        if (m.importance !== "key") break;
        const outcome = typeof m.data.outcome === "string" ? m.data.outcome : null;
        if (outcome !== "time_loss" && outcome !== "abandoned") break;
        single.push(baseLine(m, "incident", 3, cast, {
          incident: typeof m.data.kind === "string" ? m.data.kind : "other",
          outcome,
          loss: num(m.data.time_loss_seconds),
        }));
        break;
      }
      case "story.kom_passage": {
        if (m.importance !== "key") break;
        const top = Array.isArray(m.data.top) ? (m.data.top as Array<{ rider_id?: unknown }>) : [];
        const first = typeof top[0]?.rider_id === "string" ? (top[0].rider_id as string) : null;
        const line = baseLine(m, "climb", 3, cast, { name: typeof m.data.name === "string" ? m.data.name : null, category: typeof m.data.category === "string" ? m.data.category : null });
        line.riderIds = first ? [first] : [];
        line.mineIds = first && cast.mine.has(first) ? [first] : [];
        line.count = line.riderIds.length;
        single.push(line);
        break;
      }
      case "story.favorite_crack":
        single.push(baseLine(m, "crack", 3, cast));
        break;
      case "story.gap_grew":
      case "story.gap_shrank": {
        if (m.importance !== "key") break;
        const before = num(m.data.gap_before_s), after = num(m.data.gap_after_s);
        if (before == null || after == null) break;
        const gapLine = baseLine(m, "gap", 4, cast, {
          dir: m.key === "story.gap_grew" ? "grew" : "shrank",
          group: gapLineGroup(story, m),
          front: gapFront(story, m),
          before,
          after,
        });
        // #8377: afstanden er maalt ved slutpunktet; linjen staar paa det ene km med den tid, ikke som km-interval.
        if (m.km_span) {
          gapLine.km = m.km_span.to;
          gapLine.kmTo = null;
          gapLine.span = false;
          gapLine.time = m.race_time_s;
          gapLine.id = `gap-${gapLine.km}-${m.type}`;
        }
        single.push(gapLine);
        break;
      }
      case "story.split": {
        const line = baseLine(m, "split", 4, cast);
        if (m.importance === "key" || line.mineIds.length) splits.push(line);
        break;
      }
      case "story.breakaway_dropped": {
        const line = labelStoryLine(baseLine(m, "dropped", 5, cast), morning);
        if (line.mineIds.length) dropped.push(line);
        break;
      }
      case "story.groups_joined":
      case "story.group_caught":
      case "story.breakaway_regrouped":
        joins.push(baseLine(m, "joined", 6, cast));
        break;
      case "story.finish": {
        const winner = cast.finishers[0]?.riderId
          ?? (sprint ? riderIdsOf(sprint)[0] : null)
          ?? story.checkpoints.find((c) => c.kind === "finish")?.top?.[0]?.rider_id
          ?? null;
        const line = baseLine(m, "finish", 0, cast, { sprint: Boolean(sprint && Math.abs(sprint.km - m.km) <= 1) });
        line.riderIds = winner ? [winner] : [];
        line.mineIds = winner && cast.mine.has(winner) ? [winner] : [];
        line.count = line.riderIds.length;
        line.km = Math.max(line.km, finishKm);
        single.push(line);
        break;
      }
      default:
        break;
    }
  }

  // En gruppe der kommer i maal efter vinderen, er ikke "hentet": udelad gruppe-
  // bogfoering paa maal-km der ligger efter maal-tiden (eller uden tid at sammenligne).
  // Foer klyngerne samles, saa en aegte hentning lige foer maal ikke forsvinder med bogfoeringen.
  const fin = single.find((l) => l.kind === "finish");
  const afterFinish = (l: StoryLine) => Boolean(fin) && l.km >= (fin as StoryLine).km - 1e-6 && ((fin as StoryLine).time == null || l.time == null || l.time > (fin as StoryLine).time!);
  const all = [
    ...single,
    ...cluster(caught.filter((l) => !afterFinish(l)), "caught", 1),
    ...cluster(splits.filter((l) => !afterFinish(l)), "split", 4),
    ...cluster(dropped.filter((l) => !afterFinish(l)), "dropped", 5),
    ...cluster(joins.filter((l) => !afterFinish(l)), "joined", 6),
  ];
  for (const line of all) if (line.mineIds.length && line.kind !== "finish") line.priority = Math.max(0, line.priority - 1);
  // Unikke id'er (samme slags paa samme km kan forekomme to gange).
  const seen = new Map<string, number>();
  for (const line of all) {
    const n = seen.get(line.id) ?? 0;
    seen.set(line.id, n + 1);
    if (n) line.id = `${line.id}-${n}`;
  }
  // Samme prioritet: det stoerste (flest grupper/ryttere, stoerste hul) foerst,
  // derefter det senere i etapen (taettere paa afgoerelsen).
  const weight = (l: StoryLine) => (l.kind === "gap" ? Math.abs(Number(l.data.after) - Number(l.data.before)) / 60 : l.kind === "split" || l.kind === "joined" ? l.count : 0);
  const chosen = [...all].sort((a, b) => a.priority - b.priority || weight(b) - weight(a) || lineDisplayKm(b) - lineDisplayKm(a)).slice(0, max);
  const selected = chosen.sort((a, b) => lineDisplayKm(a) - lineDisplayKm(b) || Number(a.kind === "finish") - Number(b.kind === "finish") || (a.time ?? 0) - (b.time ?? 0) || a.priority - b.priority);
  return attachNarratives(selected, story, cast, narrative);
}

/** #8377: et referat viser aldrig et km-interval; en linje der daekker et stykke vej staar paa slut-km. */
export function lineDisplayKm(line: Pick<StoryLine, "km" | "kmTo">): number {
  return line.kmTo ?? line.km;
}

/** km hvor replayet skal staa naar man trykker paa linjen (slut-km for et stykke vej). */
export function lineReplayKm(line: StoryLine, distanceKm: number | null): number {
  const km = line.kmTo ?? line.km;
  return distanceKm != null ? Math.min(distanceKm, Math.max(0, km)) : Math.max(0, km);
}

// ── 2. "Split times" ───────────────────────────────────────────────────────

export interface SplitRow {
  key: string;
  kind: StoryCheckpoint["kind"];
  name: string | null;
  category: string | null;
  km: number;
  leaderTime: number | null;
  leaderIds: string[];
  leaderIsPeloton: boolean;
  leaderSize: number | null;
  /** Foerst over toppen/spurten (passagens point i loggen); kendt ogsaa uden praecise tider. */
  firstId: string | null;
  myGap: RiderGap | null;
}

export function splitRows(story: RaceStory, myRiderId: string | null): SplitRow[] {
  return story.checkpoints.map((c, i) => {
    const front = c.groups.find((g) => g.group_id === c.leader_group_id) ?? null;
    return {
      key: `${c.kind}-${c.km}-${i}`,
      kind: c.kind,
      name: c.name,
      category: c.category,
      km: c.km,
      leaderTime: story.precise_times ? c.leader_time_s : null,
      leaderIds: c.leader_rider_ids ?? [],
      leaderIsPeloton: front != null && mainGroupId(c.groups) === front.group_id,
      leaderSize: front?.size ?? (c.leader_rider_ids?.length || null),
      firstId: typeof c.top?.[0]?.rider_id === "string" ? c.top[0].rider_id : null,
      // Uden praecise tider kender loggen ikke hullerne (spec §6): intet hul.
      myGap: myRiderId && story.precise_times ? checkpointGapForRider(c, myRiderId) : null,
    };
  });
}

// ── 3. "Report": 3-5 saetninger ────────────────────────────────────────────

export interface ReportSentence { key: string; params: Record<string, string | number> }

/** #7701: de felter af raceRecap.dnfRowsForStage som referatet laeser. */
export interface OwnOutRow { rider_id?: string | null; name?: string | null; team_id?: string | number | null; reasonKey?: string; status?: string }

/**
 * #7701: dine egne ryttere der udgik paa etapen, som referat-saetninger med den
 * aarsag motoren skrev (incident-arten). Een saetning pr. aarsag. Ikke-startere
 * staar i "Your riders", ikke i et referat af selve etapen.
 */
export function ownOutSentences(rows: readonly OwnOutRow[] | null | undefined, myTeamId: string | null, cast: Cast): ReportSentence[] {
  const byKind = new Map<string, string[]>();
  for (const r of rows || []) {
    if (r.status === "dns" || myTeamId == null || r.team_id == null || String(r.team_id) !== String(myTeamId)) continue;
    const name = (r.rider_id ? cast.nameOf(String(r.rider_id)) : null) ?? surnameOf(r.name);
    if (!name) continue;
    const kind = r.reasonKey ?? "abandoned";
    byKind.set(kind, [...(byKind.get(kind) ?? []), name]);
  }
  return [...byKind].map(([kind, names]) => {
    const more = names.length - 2;
    return { key: "ownOut", params: { kind, names: more > 0 ? `${names.slice(0, 2).join(", ")} +${more}` : names.join(", ") } };
  });
}

// #7725: de ord broen skriver paa `day_word`. Ukendt ord eller aarsag giver ingen saetning.
const DAY_WORDS = new Set(["great", "good", "fatigue", "form", "illness", "rain", "wind", "heat"]);
const DAY_WORD_ORDER = ["great", "fatigue", "form", "illness", "rain", "wind", "heat", "good"];

/**
 * #7725: rytterens dag i ord efter etapen, pr. rytter. Findes kun naar kontakten
 * day_words_7725 var taendt da etapen koerte; ellers er kortet tomt og intet vises.
 * Et daarligt ord er aarsagen (vejret som sin type), saa spilleren faar forklaringen.
 */
export function dayWordsByRider(events: readonly NarrativeEvent[] | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of events ?? []) {
    if (e?.type !== "day_word") continue;
    const p = (e.params ?? {}) as { rider_id?: unknown; word?: unknown; reason?: unknown; weather?: unknown };
    const word = p.word === "bad" ? (p.reason === "weather" ? p.weather : p.reason) : p.word;
    if (typeof p.rider_id === "string" && typeof word === "string" && DAY_WORDS.has(word)) out.set(p.rider_id, word);
  }
  return out;
}

/** #7725 (ejer 8/11): dagens ord kun for dine egne i maal, ogsaa naar vinderen er en andens. Hoejst 2 saetninger: referatet er kort. */
export function dayWordSentences(events: readonly NarrativeEvent[] | null | undefined, cast: Cast): ReportSentence[] {
  const words = dayWordsByRider(events);
  if (!words.size) return [];
  const rows: Array<{ word: string; name: string }> = [];
  for (const f of cast.finishers) {
    const word = words.get(f.riderId);
    const name = cast.nameOf(f.riderId);
    if (word && name && cast.mine.has(f.riderId)) rows.push({ word, name });
  }
  // De klareste ord foerst; samme ord staar i maal-raekkefoelge (stabil sortering).
  rows.sort((a, b) => DAY_WORD_ORDER.indexOf(a.word) - DAY_WORD_ORDER.indexOf(b.word));
  return rows.slice(0, 2).map(({ word, name }): ReportSentence => (word === "great" || word === "good"
    ? { key: word === "great" ? "dayGreat" : "dayGood", params: { name } }
    : { key: `bad_day_${word}`, params: { rider: name } }));
}

/** i18n-noeglen for en referat-saetning. Den daarlige dag deler loebsfilmens tekst (#6649). */
export function reportTextKey(key: string): string {
  return key.startsWith("bad_day_") ? `detail.film.event.${key}` : `stagePageV2.story.report.${key}`;
}

/** #7754: hvem en rytter angreb sammen med, i ord. `more` = der var flere end de navngivne. */
export interface AttackCompanions { names: string; more: boolean }

/**
 * #7754: de to haendelser der beviser, at ryttere koerte fra sammen. Et baaret
 * forspring (finale_attack med gruppens ryttere) navngiver ogsaa flere, men siger
 * kun hvem der sad i gruppen; ryttere der kom til senere staar ikke her.
 */
function jointAttackRiders(m: StoryMoment): string[] {
  const joint = m.type === "breakaway_formed" || (m.type === "finale_attack" && m.data.direction === "descent");
  const list = joint && Array.isArray(m.data.rider_ids) ? m.data.rider_ids.filter((x): x is string => typeof x === "string") : [];
  return [...new Set(list)];
}

function companionsOf(ids: readonly string[], cast: Cast): AttackCompanions | null {
  const shown = knownByRank(ids, cast).slice(0, 2);
  if (!shown.length) return null;
  return { names: shown.map((id) => cast.nameOf(id) as string).join(", "), more: ids.length > shown.length };
}

/**
 * #7754: hvem din rytter senest angreb sammen med. Kun dine egne, og intet hvis
 * han kun koerte alene: `cast.mine` afgoer det, ikke kaldet.
 */
export function attackCompanions(story: RaceStory, riderId: string, cast: Cast): AttackCompanions | null {
  if (!cast.mine.has(riderId)) return null;
  for (const m of [...story.moments].reverse()) {
    const riders = jointAttackRiders(m);
    if (!riders.includes(riderId)) continue;
    const companions = companionsOf(riders.filter((id) => id !== riderId), cast);
    if (companions) return companions;
  }
  return null;
}

/**
 * #7754: referatets saetning om dine ryttere i dagens seneste faelles angreb. Et
 * angreb hvor referatets angrebs-saetning allerede navngiver alle, gentages ikke.
 */
function ownAttackSentence(story: RaceStory, cast: Cast, attack: StoryLine | undefined): { moment: StoryMoment; sentence: ReportSentence } | null {
  for (const m of [...story.moments].reverse()) {
    const riders = jointAttackRiders(m);
    if (riders.length < 2 || (m.type === "finale_attack" && riders.length <= 2 && attack && riders.every((id) => attack.riderIds.includes(id)))) continue;
    const own = knownByRank(riders.filter((id) => cast.mine.has(id)), cast);
    const subjects = own.slice(0, own.length === riders.length ? 1 : 2);
    const companions = companionsOf(riders.filter((id) => !subjects.includes(id)), cast);
    if (!subjects.length || !companions) continue;
    const mine = subjects.map((id) => cast.nameOf(id) as string).join(", ");
    return {
      moment: m,
      sentence: { key: companions.more ? "ownAttackedWithMore" : "ownAttackedWith", params: { mine, others: companions.names, count: subjects.length } },
    };
  }
  return null;
}

/** Navneopslaget filmens tekster laeser (describeEvent, LossRow). */
export function castNames(cast: Cast): { get(id: unknown): string | null } {
  return { get: (id) => cast.nameOf(String(id)) };
}

export interface OwnTimeLoss {
  entries: Array<TimeLossEntry & { shown: SpanTimelineEvent }>;
  /** Dine ryttere efter feltet som loggen ikke har en aarsag til ("" = ingen). */
  unknown: string;
}

const NO_OWN_LOSS: OwnTimeLoss = { entries: [], unknown: "" };

/**
 * #7705: hvorfor dine ryttere tabte tid, med de aarsager motoren skrev (fald med
 * grund, uheld, koerte sig tom, daarlig dag, din egen ordre). Kun ryttere der kom
 * i maal efter vinderen; udgaaede staar i ownOut. Sad en rytter efter feltet uden
 * en aarsag i loggen, staar det, i stedet for at referatet tier.
 * Uden praecise tider kender loggen ikke hullerne (spec §6): intet at sige.
 */
export function ownTimeLoss(story: RaceStory, cast: Cast, narrative: StoryNarrativeContext | null): OwnTimeLoss {
  if (!narrative || !story.precise_times) return NO_OWN_LOSS;
  const rows = cast.finishers.map((f) => ({ rider_id: f.riderId, gap_s: f.rank === 1 ? 0 : parseGap(f.gap) }));
  const lost = rows.filter((r) => cast.mine.has(r.rider_id) && r.gap_s != null && r.gap_s > 0).map((r) => r.rider_id);
  if (!lost.length) return NO_OWN_LOSS;
  const events = narrative.events as readonly TimelineEvent[];
  const riderNameById = castNames(cast);
  const found = buildOwnTimeLoss(events, { ownRiderIds: lost, effortByRider: narrative.effortByRider as ReadonlyMap<string, string> | null | undefined })
    // En aarsag uden tekst kan ikke staa; rytteren taeller da som uforklaret.
    .filter((entry) => entry.type === "drop" || describeEvent(entry.event, { riderNameById }));
  // Et fald uden grund og uden din ordre siger hvor, ikke hvorfor.
  const noReason = (entry: TimeLossEntry) => entry.type === "drop" && entry.reason === "unknown" && !entry.order && !entry.planTask;
  const ridersOf = (entry: TimeLossEntry) => (entry.type === "drop" ? entry.riderIds : [entry.riderId]);
  const explained = new Set(found.filter((entry) => !noReason(entry)).flatMap(ridersOf));
  const unexplained = lost.filter((id) => !explained.has(id));
  const fellWithoutReason = new Set(found.filter(noReason).flatMap(ridersOf));
  const behindField = new Set(ridersBehindField(rows, unexplained));
  return {
    entries: lossEntriesWithFilmKm(events as readonly SpanTimelineEvent[], found, { timelineVersion: story.timeline_version, climbs: narrative.climbs }),
    unknown: namesList(unexplained.filter((id) => fellWithoutReason.has(id) || behindField.has(id)), cast, 3),
  };
}

/**
 * Referatet: kun hvad loggen og resultatet viser, i fast raekkefoelge:
 * udbruddet (dannet), dets udfald, det sidste angreb, hvem dine angreb sammen med
 * (#7754, lige efter den haendelse det handler om), vinderen, din bedste, dagens
 * ord (#7725) og til sidst dine egne udgaaede (#7701).
 * Mindst 3 saetninger naar etapen har et resultat; hoejst 5.
 */
export function buildReport(story: RaceStory, lines: StoryLine[], cast: Cast, ownOut: readonly ReportSentence[] = [], dayWords: readonly ReportSentence[] = []): ReportSentence[] {
  const out: ReportSentence[] = [];
  const km = (v: number) => kmValue(v);
  const formed = lines.find((l) => l.kind === "formed");
  const attacks = lines.filter((l) => l.kind === "attack" && l.riderIds.length);
  const attack = attacks[attacks.length - 1];
  const ownAttack = ownAttackSentence(story, cast, attack);
  if (formed) {
    const mine = namesList(formed.mineIds, cast, 2);
    out.push(mine
      ? { key: "formedMine", params: { count: formed.count, km: km(formed.km), mine } }
      : { key: "formed", params: { count: formed.count, km: km(formed.km) } });
  }
  // Et senere udbrud er ikke det, saetningen foer fortaeller om: saa staar han efter angrebene.
  const sameBreak = ownAttack?.moment.type === "breakaway_formed" && ownAttack.moment.km === formed?.km;
  if (ownAttack && sameBreak) out.push(ownAttack.sentence);
  const outcomes = story.breakaway?.outcomes ?? null;
  if (formed && outcomes) {
    const survivors = Object.entries(outcomes).filter(([, o]) => o === "survived").map(([id]) => id);
    const caughtLines = lines.filter((l) => l.kind === "caught");
    if (survivors.length) {
      const names = namesList(survivors, cast, 2);
      if (names) out.push({ key: "survived", params: { names, count: survivors.length } });
    } else if (caughtLines.length) {
      const last = caughtLines[caughtLines.length - 1];
      out.push({ key: "caught", params: { km: km(last.kmTo ?? last.km) } });
    }
  }
  if (attack) {
    const names = namesList(attack.riderIds, cast, 2);
    const gain = typeof attack.data.gain === "number" && attack.data.gain >= 1 ? formatGapPlain(attack.data.gain) : null;
    if (names) out.push(gain ? { key: "attackGain", params: { names, km: km(attack.km), gain } } : { key: "attack", params: { names, km: km(attack.km) } });
  }
  if (ownAttack && !sameBreak) out.push(ownAttack.sentence);
  const [first, second] = cast.finishers;
  const winnerName = first ? cast.nameOf(first.riderId) : null;
  // Vandt din rytter, bruges kun din egen saetning (mineWon nedenfor), ikke begge.
  if (first && winnerName && !cast.mine.has(first.riderId)) {
    const secondName = second ? cast.nameOf(second.riderId) : null;
    const gapS = second ? parseGap(second.gap) : null;
    if (secondName && gapS != null && gapS > 0) out.push({ key: "winnerGap", params: { winner: winnerName, second: secondName, gap: formatGapPlain(gapS) } });
    else if (secondName && gapS === 0) out.push({ key: "winnerSame", params: { winner: winnerName, second: secondName } });
    else out.push({ key: "winner", params: { winner: winnerName } });
  }
  const mineRanked = cast.finishers.filter((f) => cast.mine.has(f.riderId));
  const best = mineRanked[0];
  const bestName = best ? cast.nameOf(best.riderId) : null;
  if (best && bestName && best.rank !== 1) {
    const gapS = parseGap(best.gap);
    out.push(gapS != null && gapS > 0
      ? { key: "mineGap", params: { name: bestName, rank: best.rank, gap: formatGapPlain(gapS) } }
      : { key: "mine", params: { name: bestName, rank: best.rank } });
  } else if (best && bestName && best.rank === 1) {
    out.push({ key: "mineWon", params: { name: bestName } });
  }
  // For faa saetninger: en stor top eller et hul fra kuratering fylder op.
  if (out.length < 3) {
    for (const l of lines) {
      if (out.length >= 3) break;
      if (l.kind === "climb" && l.data.name) {
        const rider = l.riderIds[0] ? cast.nameOf(l.riderIds[0]) : null;
        out.splice(Math.max(0, out.length - 2), 0, rider
          ? { key: "climbFirst", params: { name: String(l.data.name), rider } }
          : { key: "climb", params: { name: String(l.data.name), km: km(l.km) } });
      }
    }
  }
  // Sparsom log (fx flad spurtetape: kun start, spurt og maal): fyld op med fakta fra
  // resultatlisten, placeret lige efter vinder-saetningen. Aldrig opdigtet (Codex P2).
  const afterWinner = () => {
    const i = out.findIndex((r) => r.key.startsWith("winner") || r.key === "mineWon");
    return i >= 0 ? i + 1 : out.length;
  };
  if (out.length < 3) {
    // Vinderen staar med absolut tid; de andre med hul til ham.
    const sameTime = cast.finishers.filter((f, i) => i === 0 || parseGap(f.gap) === 0).length;
    if (sameTime >= 3) out.splice(afterWinner(), 0, { key: "sameTime", params: { count: sameTime } });
  }
  // Stadig for faa (Codex #6643): naeste placeringer fra resultatlisten, i
  // raekkefoelge og uden at gentage en rytter der allerede er naevnt (vinderen,
  // nr. 2 i vinder-saetningen, din bedste). Aldrig opdigtet.
  if (out.length < 3) {
    const mentioned = new Set<string>();
    if (first) mentioned.add(first.riderId);
    if (second && out.some((r) => r.key === "winnerGap" || r.key === "winnerSame")) mentioned.add(second.riderId);
    if (best) mentioned.add(best.riderId);
    let insertAt = afterWinner() + (out[afterWinner()]?.key === "sameTime" ? 1 : 0);
    for (const f of cast.finishers) {
      if (out.length >= 3) break;
      if (f.rank < 2 || mentioned.has(f.riderId)) continue;
      const name = cast.nameOf(f.riderId);
      if (!name) continue;
      const gapS = parseGap(f.gap);
      const hasGap = gapS != null && gapS > 0;
      const row: ReportSentence = f.rank === 3
        ? (hasGap ? { key: "thirdGap", params: { name, gap: formatGapPlain(gapS as number) } } : { key: "third", params: { name } })
        : (hasGap ? { key: "placedGap", params: { name, rank: f.rank, gap: formatGapPlain(gapS as number) } } : { key: "placed", params: { name, rank: f.rank } });
      out.splice(insertAt, 0, row);
      insertAt += 1;
      mentioned.add(f.riderId);
    }
  }
  // #7701: sidst, saa de ikke taeller med i fyld-reglerne. Hoejst 3 aarsager, saa
  // der altid er plads til vinderen og din bedste; resten staar i "Your riders".
  out.push(...dayWords, ...ownOut.slice(0, 3));
  // Hoejst 5 plus dagens ord og din angrebs-saetning (#7754), som aldrig skubber loebets historie ud.
  // Angrebet ryger foerst. Vinderen, din bedste og dine udgaaede bliver staaende (Codex #7701).
  const stays = (s: ReportSentence) => s.key.startsWith("winner") || s.key.startsWith("mine") || s.key.startsWith("ownAttackedWith") || s.key === "ownOut";
  while (out.length > 5 + dayWords.length + (ownAttack ? 1 : 0)) {
    const attack = out.findIndex((s) => s.key.startsWith("attack"));
    out.splice(attack >= 0 ? attack : out.findIndex((s) => !stays(s)), 1);
  }
  return out;
}

/** "+1:10" / "1:10" / "+0:00" -> sekunder; null hvis det ikke er et hul. */
export function parseGap(text: string | null | undefined): number | null {
  const m = /^\+?(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(String(text ?? "").trim());
  if (!m) return null;
  return (Number(m[1] ?? 0) * 3600) + Number(m[2]) * 60 + Number(m[3]);
}

// ── 4. Replay: hvem kører i hvilken gruppe ─────────────────────────────────

export interface Members { riders: Set<string>; includesRest: boolean }

/**
 * Gruppernes medlemmer ved km: seneste snapshot foer km, plus levetidernes
 * overgange (group_spans) frem til km - samme afspilning som kontraktens
 * replayFrames (spec §3.4), saa navnene passer til prikkerne.
 */
export function groupMembersAt(story: RaceStory, km: number): Map<string, Members> {
  const EPS = 1e-9;
  let a: StorySnapshot | null = null;
  for (const s of story.snapshots) if (s.km <= km + EPS) a = s; else break;
  const state = new Map<string, Members>();
  if (!a) return state;
  const isOutBy = riderOutBy(story, a);
  for (const g of a.groups) state.set(g.group_id, { riders: new Set(g.rider_ids), includesRest: g.includes_rest });
  // #7900: maalets grupper fra resultatet er facit; motorens overgange paa stregen maa ikke flytte rytterne igen.
  if (a.groups.some((g) => g.gap_source === "result")) return state;
  const transitions: Array<{ km: number; order: number; span: GroupSpan; join?: { km: number; rider_ids: string[] } }> = [];
  for (const s of story.group_spans ?? []) {
    if (s.to_km != null && s.to_km < s.from_km - EPS) continue;
    if (s.from_km >= a.km - EPS && s.from_km <= km + EPS) transitions.push({ km: s.from_km, order: 0, span: s });
    if (s.to_km != null && s.to_km >= a.km - EPS && s.to_km < km - EPS) transitions.push({ km: s.to_km, order: 2, span: s });
    for (const join of s.late_joins ?? []) if (join.km >= a.km - EPS && join.km <= km + EPS) transitions.push({ km: join.km, order: 1, span: s, join });
  }
  transitions.sort((x, y) => x.km - y.km || x.order - y.order);
  for (const { order, span, join } of orderMergeChains(transitions)) {
    if (join) {
      const target = state.get(span.group_id);
      if (!target) continue;
      for (const r of join.rider_ids) {
        if (isOutBy(r, join.km)) continue; // som medlemskabet: den udgåede kører aldrig igen
        for (const g of state.values()) g.riders.delete(r);
        target.riders.add(r);
      }
    } else if (order === 0) {
      if (state.has(span.group_id)) continue;
      for (const r of span.rider_ids ?? []) for (const g of state.values()) g.riders.delete(r);
      state.set(span.group_id, { riders: new Set(span.rider_ids ?? []), includesRest: false });
    } else {
      const from = state.get(span.group_id);
      if (!from || !span.into_group_id) continue;
      const into = state.get(span.into_group_id) ?? { riders: new Set<string>(), includesRest: false };
      for (const r of from.riders) into.riders.add(r);
      into.includesRest = into.includesRest || from.includesRest;
      state.delete(span.group_id);
      state.set(span.into_group_id, into);
    }
  }
  return state;
}

/** Gruppen rytteren kører i: eksplicit medlem, ellers resten. */
export function groupOfRider(members: Map<string, Members>, riderId: string): string | null {
  for (const [id, g] of members) if (g.riders.has(riderId)) return id;
  for (const [id, g] of members) if (g.includesRest) return id;
  return null;
}

/** Hele etapen som frames pr. km (kontraktens replayFrames med finale = hele etapen). */
export function wholeStageFrames(story: RaceStory): ReplayFrame[] {
  if (story.time_trial || story.distance_km == null) return [];
  return replayFrames(story, { finaleKm: story.distance_km, stepKm: 1 });
}

/** Seneste frame ved eller foer km. */
export function frameAt(frames: ReplayFrame[], km: number): ReplayFrame | null {
  let out: ReplayFrame | null = null;
  for (const f of frames) if (f.km <= km + 1e-9) out = f; else break;
  return out;
}

export interface ReplayGroup {
  groupId: string;
  /** km paa vejen; null = afstanden er ukendt (ingen praecise tider). */
  km: number | null;
  gapS: number;
  size: number | null;
  front: boolean;
  /** Hovedgruppen paa stedet (mainGroupId): den eneste der hedder "Feltet". */
  peloton: boolean;
  mine: string[];
  riderIds: string[];
  /** Gruppen rummer ogsaa feltets unavngivne ryttere, som ikke staar i riderIds (#6350). */
  includesRest?: boolean;
  /** Loggen har ikke maalt gruppen, mens den koerte for sig selv: gapS er kun til raekkefoelgen (#6350). */
  unmeasured?: boolean;
  /** Sekunder efter hver gruppe foran, maalt dér, hvor gruppen selv er nu (#6350). Mangler en gruppe, kender loggen det ikke. */
  behind?: ReadonlyMap<string, number>;
}

/** Gruppernes plads paa profilen ved km, med dine ryttere og medlemmerne. */
export function replayGroupsAt(story: RaceStory, frames: ReplayFrame[], km: number, cast: Cast): ReplayGroup[] {
  const frame = frameAt(frames, km);
  if (!frame) return [];
  const members = groupMembersAt(story, km);
  const mineByGroup = new Map<string, string[]>();
  for (const id of cast.mine) {
    const g = groupOfRider(members, id);
    if (g) mineByGroup.set(g, [...(mineByGroup.get(g) ?? []), id]);
  }
  const main = mainGroupId(frame.groups);
  // Er der kun een gruppe paa vejen, er der ingen at vaere efter: hullet er regnet mellem to maalinger mod en front, der er vaek.
  // Billedet er fra seneste hele kilometer. Er nogen koert vaek siden, staar de i members, og saa er gruppen ikke alene.
  const alone = frame.groups.length === 1 && [...members.values()].filter((g) => g.includesRest || g.riders.size > 0).length <= 1;
  return frame.groups.map((g) => ({
    groupId: g.group_id,
    km: alone ? km : g.km_behind == null ? (g.gap_s === 0 ? km : null) : Math.max(0, km - g.km_behind),
    gapS: alone ? 0 : g.gap_s,
    size: g.size,
    front: alone || g.gap_s === 0,
    peloton: g.group_id === main,
    mine: mineByGroup.get(g.group_id) ?? [],
    riderIds: [...(members.get(g.group_id)?.riders ?? [])],
  }));
}

/**
 * Hvilke grupper der faar et navn: fronten, din forreste gruppe (altid) og
 * hoejst `extra` andre i hul-orden. Resten samles (antal grupper, ryttere,
 * hul-spaend). Dine ryttere i senere grupper staar i den samlede linje.
 */
export function pickGroups<T extends { groupId: string; gapS: number; size: number | null; front: boolean; mine: string[]; unmeasured?: boolean }>(groups: T[], extra = 3, keep: string | null = null): { shown: T[]; rest: { groups: number; riders: number; minGap: number; maxGap: number; unmeasured?: number } | null } {
  const sorted = [...groups].sort((a, b) => a.gapS - b.gapS || a.groupId.localeCompare(b.groupId));
  const shown: T[] = [];
  const front = sorted.find((g) => g.front) ?? sorted[0];
  if (front) shown.push(front);
  const mineFirst = sorted.find((g) => g.mine.length);
  if (mineFirst && mineFirst !== front) shown.push(mineFirst);
  let added = 0;
  // #6350: gruppen til en valgt melding er med og tager en af de oevrige pladser.
  const kept = sorted.find((g) => g.groupId === keep);
  if (kept && !shown.includes(kept) && extra > 0) { shown.push(kept); added += 1; }
  for (const g of sorted) {
    if (added >= extra) break;
    if (shown.includes(g)) continue;
    shown.push(g);
    added += 1;
  }
  // Koerer to grupper lige op, staar den, der foerer, oeverst.
  shown.sort((a, b) => Number(b.front) - Number(a.front) || a.gapS - b.gapS || a.groupId.localeCompare(b.groupId));
  const left = sorted.filter((g) => !shown.includes(g));
  const measured = left.filter((g) => !g.unmeasured), ends = measured.length ? measured : left;
  const rest = left.length
    ? { groups: left.length, riders: left.reduce((s, g) => s + (g.size ?? 0), 0), minGap: ends[0].gapS, maxGap: ends[ends.length - 1].gapS,
      // #6350: hvor mange af dem loggen ikke har maalt. Er det alle, er afstanden kun filmens skoen og maa ikke vises.
      ...(measured.length < left.length ? { unmeasured: left.length - measured.length } : {}) }
    : null;
  return { shown, rest };
}

// ── 5. Final 5 km ─────────────────────────────────────────────────────────

export const FINALE_KM = 5;
export const FINALE_STEP_KM = 0.1;

export interface FinaleData {
  startKm: number;
  endKm: number;
  /** Foererens tid ved 5 km-skiltet og paa stregen. */
  t0: number;
  tLeaderEnd: number;
  frames: ReplayFrame[];
  line: Array<{ km: number; time: number }>;
}

/** Kun med praecise tider og en foererlinje der naar stregen; ellers null (knappen skjules). */
export function finaleData(story: RaceStory): FinaleData | null {
  if (!story.precise_times || story.time_trial || story.distance_km == null) return null;
  const line = (story.leader_line ?? []).filter((p) => Number.isFinite(p.km) && Number.isFinite(p.time)).sort((a, b) => a.km - b.km);
  if (line.length < 2) return null;
  const endKm = story.distance_km;
  const startKm = Math.max(0, endKm - FINALE_KM);
  const t0 = leaderTimeOnLine(line, startKm);
  const tLeaderEnd = leaderTimeOnLine(line, endKm);
  if (t0 == null || tLeaderEnd == null || tLeaderEnd <= t0) return null;
  const frames = replayFrames(story, { finaleKm: FINALE_KM, stepKm: FINALE_STEP_KM }).filter((f) => f.km >= startKm - 1e-6);
  if (!frames.length) return null;
  return { startKm, endKm, t0, tLeaderEnd, frames, line };
}

function leaderTimeOnLine(line: Array<{ km: number; time: number }>, km: number): number | null {
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    if (b.km >= km - 1e-9) {
      if (b.km === a.km) return b.time;
      return a.time + ((b.time - a.time) * (km - a.km)) / (b.km - a.km);
    }
  }
  return null;
}

/** Foererens km ved race-tid t: samme helper som replayFrames i backend (ét sted). */
export const leaderKmAt: (line: Array<{ km: number; time: number }>, t: number) => number = leaderKmAtJs;

/** Hullet for hver gruppe ved foererens km (lineaert mellem finale-frames). */
function gapsAt(frames: ReplayFrame[], km: number): FrameGroup[] {
  let a = frames[0], b = frames[frames.length - 1];
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].km <= km + 1e-9) a = frames[i];
    if (frames[i].km >= km - 1e-9) { b = frames[i]; break; }
  }
  if (a === b || b.km === a.km) return a.groups;
  const f = (km - a.km) / (b.km - a.km);
  const inB = new Map(b.groups.map((g) => [g.group_id, g]));
  return a.groups.map((g) => {
    const n = inB.get(g.group_id);
    return n ? { ...g, gap_s: g.gap_s + (n.gap_s - g.gap_s) * f } : g;
  });
}

export interface FinaleGroup extends ReplayGroup { km: number; finished: boolean; toGoKm: number }
export interface FinaleState { t: number; leaderKm: number; toGoKm: number; leaderFinished: boolean; groups: FinaleGroup[] }

/**
 * Tilstanden ved race-tid t: en gruppe med hul g er dér hvor foereren var
 * g sekunder tidligere (samme bevaegelse som kontraktens km_behind).
 */
export function finaleStateAt(story: RaceStory, data: FinaleData, cast: Cast, t: number): FinaleState {
  const leaderKm = Math.min(data.endKm, leaderKmAt(data.line, Math.min(t, data.tLeaderEnd)));
  const members = groupMembersAt(story, leaderKm);
  const mineByGroup = new Map<string, string[]>();
  for (const id of cast.mine) {
    const g = groupOfRider(members, id);
    if (g) mineByGroup.set(g, [...(mineByGroup.get(g) ?? []), id]);
  }
  const onRoad = gapsAt(data.frames, leaderKm);
  const main = mainGroupId(onRoad);
  const groups = onRoad.map((g) => {
    const km = Math.min(data.endKm, leaderKmAt(data.line, t - g.gap_s));
    return {
      groupId: g.group_id,
      km,
      gapS: Math.max(0, Math.round(g.gap_s)),
      size: g.size,
      front: g.gap_s < 0.5,
      peloton: g.group_id === main,
      mine: mineByGroup.get(g.group_id) ?? [],
      riderIds: [...(members.get(g.group_id)?.riders ?? [])],
      finished: t - g.gap_s >= data.tLeaderEnd - 1e-6,
      toGoKm: Math.max(0, data.endKm - km),
    };
  });
  return { t, leaderKm, toGoKm: Math.max(0, data.endKm - leaderKm), leaderFinished: t >= data.tLeaderEnd - 1e-6, groups };
}

/** Afspilningens slut: sidste viste gruppe paa stregen (hoejst 10 min efter foereren). */
export function finaleEndTime(story: RaceStory, data: FinaleData, cast: Cast): number {
  const atLine = finaleStateAt(story, data, cast, data.tLeaderEnd);
  const { shown } = pickGroups(atLine.groups);
  const lastGap = Math.max(0, ...shown.map((g) => g.gapS));
  return data.tLeaderEnd + Math.min(600, lastGap) + 4;
}

/** Oejeblikke i finalen (kuraterede linjer i de sidste 5 km) til billedteksten. */
export function finaleCaptions(lines: StoryLine[], data: FinaleData): StoryLine[] {
  return lines.filter((l) => l.km >= data.startKm - 1e-6 && !l.span).sort((a, b) => a.km - b.km);
}

/**
 * #6643 · Hvilke afstandsmaerker i Final 5 km der faar tekst. Stregerne tegnes
 * altid; teksten springes over naar den ville ramme et maerke med hoejere
 * prioritet (beta 15/10: "500 M200 M" mast sammen paa PC, "1 KM500 M" paa mobil).
 * Prioritet = raekkefoelgen i `markers` (km-maerkerne foerst, saa 500 m, saa 200 m).
 * `x` er maerkets midte i px; det foerste maerke er venstrestillet (anchor start).
 */
export function finaleMarkerLabelsShown(markers: Array<{ x: number; label: string; start?: boolean }>, fontSize: number, minGapPx = 6): boolean[] {
  // Bred skrift + .08em spatiering: ca. 0,72 em pr. tegn (overvurderer hellere end under).
  const widthOf = (label: string) => label.length * fontSize * 0.72;
  const placed: Array<[number, number]> = [];
  return markers.map(({ x, label, start }) => {
    const w = widthOf(label);
    const box: [number, number] = start ? [x, x + w] : [x - w / 2, x + w / 2];
    if (placed.some(([a, b]) => box[0] < b + minGapPx && box[1] > a - minGapPx)) return false;
    placed.push(box);
    return true;
  });
}
