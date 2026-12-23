// #6350 · Referatet fortæller en hændelse på det tidspunkt, gruppen selv er fremme.
//
// Ejerens valg 21/12: 1A først det rigtige tidspunkt i den film, der findes, så forklaringen;
// 2A hændelsen, gruppens forklaring, egne ryttere; 3A et tryk viser filmen ved den præcise løbstid.
//
// Én regel bærer det hele: tiden på linjen = filmens ur, når linjen kommer = uret efter et tryk.
//   - En linje kommer, når fronten har passeret stedet, og loggens egen tid er nået.
//   - Kender loggen ikke tiden, følger linjen kilometeren, og der står ingen tid. Kun det,
//     fronten selv passerer (en top, et udbrud der bliver til, mål), har frontens tid.
//   - En samlet linje fortæller kun de hændelser, der er sket. Ligger de langt fra hinanden i
//     tid, bliver de til flere linjer. Grupper med dine ryttere står for sig, én linje pr. årsag;
//     de øvrige samles.
//   - Kun en gruppe med dine ryttere bliver forklaret. Andres ordrer er private, og en forklaring, der
//     mangler, må heller ikke røbe dem: om den mangler, afgøres kun af dine egne ordrer.
//   - Ingen bliver sat af en gruppe, der endnu ikke har hentet ham (v6OwnTimeStory).
// Udvalget af linjer (højst otte) og ordene er de samme som før.
import type { TimelineEvent } from "../../../lib/stageSplitTimes.ts";
import type { AttackStoryLine } from "../AttackStory8045.tsx";
import { groupMembersAt, groupOfRider, type GroupSpan, type RaceStory, type ReplayGroup, type StoryLine, type StoryNarrative } from "../stagePageV2/raceStoryModel.ts";
import type { V6ClockEvent, V6FilmClock } from "./v6FilmClock.ts";
import type { V6FilmLine, V6SplitLine } from "./v6RaceFilmModel.ts";

type ReportLine = V6FilmLine | V6SplitLine | AttackStoryLine;

/** Årsagerne, filmen har ord for. */
const REASONS = ["climb_deficit", "wprime_depleted", "mixed", "grupetto", "cobbles_sector"] as const;
export type SplitReason = (typeof REASONS)[number];

/** Dine egne ordrer på etapen (effectiveEffortByRider). null = ikke hentet. */
export interface V6OwnOrders {
  get(riderId: string): unknown;
  taskAt?(events: readonly TimelineEvent[], riderId: string, km: number): string | null;
}

export type V6OwnTimeLine<T = ReportLine> = T & {
  /** Løbstiden, hvor hændelsen kendes; null = loggen kender den ikke, så linjen følger kilometeren. */
  known: number | null;
  /** Motorens årsag til, at gruppen tabte tid. null = ingen dokumentation, så ingen forklaring. */
  reason: SplitReason | null;
  /** Linjen handler om én rytter, der tabte tid til sin gruppe. Så nævner sætningen ham i stedet for "en gruppe". */
  alone: boolean;
  /** Rytterne i hændelsen (den seneste, når linjen samler flere). Et tryk på linjen finder deres gruppe. */
  latest: string[];
};

export interface V6OwnTimeReport {
  /** Linjerne, der er sket, når fronten er ved km, og uret viser tiden (Infinity = i mål). */
  at(km: number, time: number): V6OwnTimeLine[];
  /** Er der mere at fortælle senere? */
  more(km: number, time: number): boolean;
  /** Hvor filmen står, når linjen lige er sket: frontens samtidige sted og løbstiden. Vinderens linje viser løbet i mål. */
  film(line: V6OwnTimeLine): { km: number; known_time: number | null };
  /** Udbruddet og indhentningerne, dér hvor filmen skal stå for at vise dem. */
  chapters: Array<Pick<StoryLine, "kind" | "km">>;
}

/** En hændelse og det, loggen ved om, hvornår den skete. */
interface Part { line: ReportLine; km: number; known: number | null; time: number | null; reason: SplitReason | null; alone: boolean; at: number }
interface Entry { id: string; order: number; base: ReportLine; parts: Part[] }

/** Loggens tider er afrundet til hundrededele. */
const TIME_EPS = 0.006;
const KM_EPS = 1e-6;
/** Loggens steder er afrundet til ti meter. */
const SAME_PLACE_KM = 0.006;
/** Er loggens egen tid mere end dette før fronten er på stedet, modsiger loggen sig selv (som i clock.isPossible). */
const IMPOSSIBLE_S = 5;
/** Er gruppen længere væk end dette fra hændelsens sted, passer loggens tid og sted ikke sammen. */
const MARK_KM = 1;
/** Hændelser af samme slags er én linje, når der højst er så lang tid imellem dem. */
const SAME_LINE_S = 120;
/** Det fronten selv passerer: linjens tid er frontens. */
const FRONT_KINDS = new Set(["formed", "climb", "gcLead", "finish", "splitTime"]);

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const placeOf = (line: ReportLine) => line.kmTo ?? line.km;
const ridersOf = (line: ReportLine): string[] => ("riderIds" in line ? line.riderIds : line.rider_ids);

/**
 * Loggens rækkefølge er facit, men stedet for et split er et skøn. Det kan ligge før det sted, hvor rytterens
 * egen gruppe bliver hentet af den, han bliver sat fra. Så kører han i sin egen gruppe, til den er hentet, og
 * er derefter i den gruppe, loggen satte ham i. Hvornår han blev sat, ved ingen, så splittet nævner ham ikke.
 */
function untilCaught(story: RaceStory): RaceStory {
  const spans = story.group_spans ?? [], finish = (story.distance_km ?? 0) - SAME_PLACE_KM;
  const alive = (id: string | null, km: number) =>
    spans.findLast((s) => s.group_id === id && s.from_km <= km + KM_EPS && (s.to_km == null || s.to_km >= km - KM_EPS));
  /** Hvor gruppen går op i den anden, også gennem andre grupper, og navnene undervejs. null = ikke på vejen. */
  const reaches = (id: string, other: string, km: number) => {
    const names = new Set<string>();
    for (let span = alive(id, km); span?.to_km != null && span.into_group_id && span.to_km < finish && !names.has(span.group_id);) {
      names.add(span.group_id);
      if (span.into_group_id === other) return { to: span.to_km, names };
      span = alive(span.into_group_id, span.to_km);
    }
    return null;
  };
  const isSplit = (m: RaceStory["moments"][number]) => m.key === "story.split" && Array.isArray(m.data.rider_ids) && typeof m.data.source_group_id === "string";
  const held = new Map<string, Array<{ from: number; to: number; names: Set<string> }>>();
  const isHeld = (rider: string, km: number, source: unknown) =>
    held.get(rider)?.some((h) => km >= h.from - KM_EPS && km < h.to - KM_EPS && !h.names.has(String(source))) ?? false;
  for (const m of story.moments.filter(isSplit)) {
    if (!spans.some((s) => s.into_group_id && s.to_km != null && s.from_km < m.km && s.to_km > m.km + SAME_PLACE_KM && s.to_km < finish)) continue;
    const before = groupMembersAt(story, m.km - KM_EPS), source = m.data.source_group_id as string;
    for (const rider of m.data.rider_ids as string[]) {
      const group = groupOfRider(before, rider);
      const caught = group && group !== source && !isHeld(rider, m.km, source) ? reaches(group, source, m.km) : null;
      if (caught) held.set(rider, [...(held.get(rider) ?? []), { from: m.km, ...caught }]);
    }
  }
  if (!held.size) return story;
  const joins = new Map<GroupSpan, Map<number, string[]>>();
  for (const [rider, times] of held) for (const { to } of times) {
    const span = alive(groupOfRider(groupMembersAt(story, to + KM_EPS), rider), to + KM_EPS);
    if (!span) continue;
    const at = joins.get(span) ?? joins.set(span, new Map()).get(span)!;
    at.set(to, [...(at.get(to) ?? []), rider]);
  }
  return {
    ...story,
    group_spans: spans.map((s) => ({
      ...s, rider_ids: s.rider_ids?.filter((id) => !isHeld(id, s.from_km, s.source_group_id)),
      late_joins: [...(s.late_joins ?? []).map((j) => ({ ...j, rider_ids: j.rider_ids.filter((id) => !isHeld(id, j.km, s.source_group_id)) })),
        ...[...(joins.get(s) ?? [])].map(([km, rider_ids]) => ({ km, rider_ids }))],
    })),
    moments: story.moments.flatMap((m) => {
      if (!isSplit(m)) return [m];
      const all = m.data.rider_ids as string[], rider_ids = all.filter((id) => !isHeld(id, m.km, m.data.source_group_id));
      return rider_ids.length === all.length ? [m] : rider_ids.length ? [{ ...m, data: { ...m.data, rider_ids } }] : [];
    }),
  };
}

/**
 * Løbshistorien, som filmen på gruppens eget tidspunkt læser den. Et ryk fremad står i loggen som et split med
 * negativt hul. Den, der kører fra sin gruppe, bliver ikke sat, så rykket tæller ikke med i "En gruppe bliver
 * sat". Angrebet har sin egen linje.
 */
export function v6OwnTimeStory(story: RaceStory): RaceStory {
  const told = untilCaught(story);
  return { ...told, moments: told.moments.filter((m) => m.key !== "story.split" || !((num(m.data.gap_seconds) ?? 0) < 0)) };
}

/** Hvert split, hvor gruppen tabte tid, slået op på gruppe og sted: årsagen (null = filmen har ikke ord for den), stykkets slutning og antallet i loggens gruppe. */
function documentedSplits(events: readonly V6ClockEvent[]): Map<string, { reason: SplitReason | null; toKm: number; size: number }> {
  const out = new Map<string, { reason: SplitReason | null; toKm: number; size: number }>();
  for (const e of events) {
    const p = e.params ?? {};
    const km = num(p.exact_km) ?? num(e.km);
    if (e.type !== "peloton_splits" || km == null || !((num(p.gap_seconds) ?? 0) > 0)) continue;
    out.set(`${String(p.group_id)}|${round2(km)}`, { reason: REASONS.find((r) => r === p.cause) ?? null, toKm: num(e.km) ?? km, size: Array.isArray(p.rider_ids) ? p.rider_ids.length : 0 });
  }
  return out;
}

export function v6OwnTimeReport(lines: readonly ReportLine[], clock: V6FilmClock, events: readonly V6ClockEvent[] | null | undefined, distanceKm: number, ownOrders: V6OwnOrders | null = null): V6OwnTimeReport {
  const splits = documentedSplits(events ?? []);
  const nobody = { nameOf: () => null, rankOf: () => null, finishers: [] };
  const riderLed = (riderId: string | undefined, time: number) => riderId != null
    && clock.groupsAt(time, { ...nobody, mine: new Set([riderId]) }).some((g) => g.front && g.mine.length > 0);

  /** Loggens egen tid for hændelsen; null når den ikke kender den. */
  const ownTime = (line: ReportLine, passes: number): number | null => {
    if (line.kind === "attackStory") return line.known_time ?? line.time;
    if (line.kind === "climbAttack") return line.time;
    if (line.kind === "splitTime") return null;
    // Afstanden er målt, da den bageste gruppe kom frem.
    if (line.kind === "gap") return passes + Number(line.data.after);
    return line.log?.time ?? null;
  };
  const splitKey = (line: StoryLine, km: number) => `${line.log?.groupId}|${round2(km)}`;
  /** Havde rytteren din ordre om at køre i grupetto på det stykke, hvor gruppen blev sat? */
  const inGrupetto = (riderId: string, toKm: number) =>
    (ownOrders?.taskAt?.((events ?? []) as readonly TimelineEvent[], riderId, toKm) ?? ownOrders?.get(riderId)) === "grupetto";
  const reasonOf = (line: ReportLine, km: number): SplitReason | null => {
    if ((line.kind !== "split" && line.kind !== "dropped") || !line.mineIds.length) return null;
    const split = splits.get(splitKey(line, km));
    // En blandet årsag er gruppens. Hvilken del der gjaldt en enkelt rytter, siger loggen ikke.
    if (!split?.reason || (split.reason === "mixed" && line.riderIds.length < 2)) return null;
    if (line.mineIds.length === split.size) return split.reason;
    // Er andre hold med, står der aldrig en årsag, når din egen rytter havde ordre om grupetto: deres ordrer er private.
    const silent = !ownOrders || split.reason === "grupetto" || line.mineIds.some((id) => inGrupetto(id, split.toKm));
    return silent ? null : split.reason;
  };
  const partOf = (line: ReportLine): Part => {
    const km = placeOf(line);
    const passes = clock.timeAt(km);
    const own = ownTime(line, passes);
    const known = own != null && own >= passes - IMPOSSIBLE_S && clock.isPossible(km, own) ? own : null;
    const front = FRONT_KINDS.has(line.kind) || (line.kind === "survived" && km >= distanceKm - 0.01)
      || (line.kind === "incident" && riderLed(line.riderIds[0], passes));
    return { line, km, known, time: known ?? (front && own == null ? passes : null), reason: reasonOf(line, km),
      alone: line.kind === "split" && line.riderIds.length === 1 && splits.has(splitKey(line, km)), at: Math.max(passes, known ?? -Infinity) };
  };

  const entries: Entry[] = [];
  lines.forEach((base, order) => {
    const parts = ("parts" in base && base.parts?.length ? base.parts : [base]).map(partOf).sort((a, b) => a.at - b.at);
    const open = new Map<string, Entry>();
    let count = 0;
    for (const part of parts) {
      const key = part.line.kind === "split" && part.line.mineIds.length ? `mine-${part.reason}` : "others";
      let entry = open.get(key);
      if (!entry || part.at - entry.parts[entry.parts.length - 1].at > SAME_LINE_S) {
        entry = { id: count === 0 ? base.id : `${base.id}~${count}`, order, base, parts: [] };
        count += 1;
        open.set(key, entry);
        entries.push(entry);
      }
      entry.parts.push(part);
    }
  });

  const happened = (part: Part, km: number, time: number) => part.km <= km + KM_EPS && (part.known == null || part.known <= time + TIME_EPS);
  /** Linjen med de hændelser, der er sket. Sted og tid er den senestes. */
  const told = ({ id, base, parts }: Entry, known: Part[]): V6OwnTimeLine => {
    const latest = known[known.length - 1];
    const seen = { id, time: latest.time, known: latest.known, latest: ridersOf(latest.line), alone: known.length === 1 && latest.alone,
      reason: known.every((p) => p.reason === latest.reason) ? latest.reason : null };
    if (!("parts" in base) || !base.parts?.length) return { ...base, ...seen };
    const of = known.map((p) => p.line as StoryLine);
    const riderIds = [...new Set(of.flatMap(ridersOf))];
    const narratives = base.narratives?.filter((n: StoryNarrative) => n.km == null
      ? known.length === parts.length
      : known.some((p) => Math.abs(p.km - (n.km as number)) < KM_EPS && (n.riderIds ?? []).every((r) => ridersOf(p.line).includes(r))));
    return {
      ...base, ...seen, km: latest.km, kmTo: null, span: false, count: known.length, riderIds,
      mineIds: [...new Set(of.flatMap((l) => l.mineIds))], data: { ...base.data, riders: riderIds.length }, narratives,
    };
  };
  const at = (km: number, time: number) => entries
    .flatMap((entry) => {
      const known = entry.parts.filter((p) => happened(p, km, time));
      return known.length ? [{ line: told(entry, known), when: known[known.length - 1].at, order: entry.order }] : [];
    })
    .sort((a, b) => Number(a.line.kind === "finish") - Number(b.line.kind === "finish") || a.when - b.when || a.order - b.order)
    .map(({ line }) => line);
  const film = (line: Pick<V6OwnTimeLine, "km" | "known">) => ({
    km: Math.min(distanceKm, Math.max(line.km, line.known != null ? clock.kmAt(line.known) : 0)),
    known_time: line.known,
  });

  return {
    at,
    more: (km, time) => entries.some((entry) => entry.parts.some((p) => !happened(p, km, time))),
    film: (line) => (line.kind === "finish" ? { km: distanceKm, known_time: null } : film({ km: placeOf(line), known: line.known })),
    chapters: entries.filter(({ base }) => base.kind === "formed" || base.kind === "caught").sort((a, b) => a.parts[0].at - b.parts[0].at)
      .map(({ base, parts }) => ({ kind: base.kind as StoryLine["kind"], km: film(parts[0]).km })),
  };
}

function groupOf(line: V6OwnTimeLine, groups: readonly ReplayGroup[]): ReplayGroup | undefined {
  if (line.kind === "gap") return groups.find((g) => g.groupId === line.log?.groupId);
  if (!line.latest.length) return line.kind === "splitTime" ? groups.find((g) => g.front) : undefined;
  // Hentes flere på én gang, kan de køre videre i hver sin gruppe. Den, der ikke er nævnt i en gruppe, er i resten.
  const named = new Set(groups.flatMap((g) => g.riderIds));
  const inside = (g: ReplayGroup) => line.latest.filter((id) => g.riderIds.includes(id) || (g.includesRest && !named.has(id))).length;
  return groups.reduce<ReplayGroup | undefined>((most, g) => (inside(g) > (most ? inside(most) : 0) ? g : most), undefined);
}

/**
 * 3A: gruppen, en linje handler om, blandt grupperne på vejen lige nu. Kun for en linje med tid, og kun
 * når gruppen er ved hændelsens sted: ellers ville markeringen pege et forkert sted hen. En angribers
 * afstand kendes først, når gruppen bagved er målt, så dér er han kørt videre fra stedet.
 */
export function v6MarkedGroup(line: V6OwnTimeLine | null | undefined, groups: readonly ReplayGroup[]): string | null {
  if (!line || line.time == null || (line.kind === "incident" && line.data.outcome === "abandoned")) return null;
  const group = groupOf(line, groups);
  if (!group || group.km == null) return group?.groupId ?? null;
  const past = group.km - placeOf(line);
  const riddenOn = past > 0 && line.kind === "attackStory" && (line.phase === "held" || line.phase === "checkpoint");
  return riddenOn || Math.abs(past) <= MARK_KM ? group.groupId : null;
}
