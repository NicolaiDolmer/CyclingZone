// #6350 · Referatet fortæller en hændelse på det tidspunkt, gruppen selv er fremme.
//
// Ejerens valg 21/12: 1A først det rigtige tidspunkt i den film, der findes, så forklaringen;
// 2A hændelsen, gruppens forklaring, egne ryttere; 3A et tryk viser filmen ved den præcise løbstid.
//
// Én regel bærer det hele: tiden på linjen = filmens ur, når linjen kommer = uret efter et tryk.
//   - En linje kommer, når fronten har passeret stedet, og loggens egen tid er nået.
//   - Kender loggen ikke tiden, følger linjen kilometeren, og der står ingen tid. Kun det,
//     fronten selv passerer (en top, et udbrud der bliver til, mål), har frontens tid.
//   - Holder et angreb hjem, er linjens tid rytterens egen måltid. Linjen kommer og står først, når gruppen
//     bagved er i mål: før det er afstanden ikke målt. Er noget senere fortalt imens, står linjen uden tid, så
//     uret aldrig går tilbage.
//   - Modsiger loggen sin egen tid, står den ikke på linjen. Linjen kommer, når grupperne i filmen skifter.
//   - En samlet linje kommer først, når alle dens hændelser er sket, og så står den fast. Ligger de langt fra
//     hinanden, bliver de til flere linjer. Grupper med dine ryttere står for sig, én linje pr. årsag.
//   - Kun en gruppe med dine ryttere bliver forklaret. Andres ordrer er private, og en forklaring, der
//     mangler, må heller ikke røbe dem: om den mangler, afgøres kun af dine egne ordrer.
//   - Ingen bliver sat af en gruppe, der endnu ikke har hentet ham. Linjen kommer, når han er hentet, med
//     det sted og uden en tid (v6OwnTimeStory).
//   - Linjen har ét sted og én tid, og begge er løbets: hvor de forreste er, når det sker. Loggen måler hver
//     gruppe ved faste steder, og grupperne kommer forbi på hver sin tid. Stod gruppens sted på linjen, sprang
//     kilometeren frem og tilbage (ejeren 27/12). Sker det længere tilbage på vejen, siger linjen hvor langt.
// Kurateringen har højst otte pladser. En afsætning kan beholde sin plads, når et ryk fremad fjernes.
import type { TimelineEvent } from "../../../lib/stageSplitTimes.ts";
import type { AttackStoryLine } from "../AttackStory8045.tsx";
import {
  curateMoments, groupMembersAt, groupOfRider, lineDisplayKm, type Cast, type CaughtLater, type GroupSpan, type RaceStory, type ReplayGroup, type StoryLine, type StoryMoment, type StoryNarrativeContext,
} from "../stagePageV2/raceStoryModel.ts";
import type { V6ClockEvent, V6FilmClock } from "./v6FilmClock.ts";
import type { V6FilmLine, V6SplitLine } from "./v6RaceFilmModel.ts";
import type { ChaseLine } from "./chaseFilmModel.ts";

type ReportLine = V6FilmLine | V6SplitLine | AttackStoryLine | ChaseLine;

/** Årsagerne, filmen har ord for. */
const REASONS = ["climb_deficit", "wprime_depleted", "mixed", "grupetto", "cobbles_sector"] as const;
export type SplitReason = (typeof REASONS)[number];

/** Dine egne ordrer på etapen (effectiveEffortByRider). null = ikke hentet. */
export interface V6OwnOrders {
  get(riderId: string): unknown;
  taskAt?(events: readonly TimelineEvent[], riderId: string, km: number): string | null;
}

type Told<T = ReportLine> = T & {
  /** Løbstiden, hvor hændelsen kendes; null = loggen kender den ikke, så linjen følger kilometeren.
   * Har linjen en her, men ingen tid (time), er det kun filmens: da skifter grupperne (clock.happens), eller
   * da blev rytterne hentet, og de blev først sat efter det. */
  known: number | null;
  /** Motorens årsag til, at gruppen tabte tid. null = ingen dokumentation, så ingen forklaring. */
  reason: SplitReason | null;
  /** Loggen satte én rytter af alene. Så nævner sætningen ham i stedet for "en gruppe". */
  alone: boolean;
  /** Rytterne i hændelsen. Et tryk på linjen finder deres gruppe. */
  latest: string[];
};

/** Hvor løbet er, når linjen kommer: de forrestes sted, præcis som filmens egen kilometer efter et tryk på linjen. */
export interface V6RaceStamp {
  /** Med én decimal, som den vises. */
  km: number;
  /** Løbet er samme sted som på linjen før. De er ét sæt, så kilometeren står kun på den første. */
  joined: boolean;
  /** Hvor på vejen det skete, når det er et andet sted end km. null = samme sted, eller ingen målt tid. */
  atKm: number | null;
  /** Så langt bag de forreste skete det: km minus atKm, som de vises. null = under en kilometer, eller en målt afstand, hvor gruppen foran selv er de forreste. */
  behindKm: number | null;
  /** atKm er stedet, hvor en afstand mellem to grupper er målt. */
  measured: boolean;
  /** Vinderen er i mål, så behindKm er vejen, gruppen havde tilbage. */
  home: boolean;
  /** Tiden er kendt, men ligger før en linje længere oppe, så den står ikke. */
  earlier?: true;
}

export type V6OwnTimeLine<T = ReportLine> = Told<T> & { race: V6RaceStamp };

export interface V6OwnTimeReport {
  /** Linjerne, der er sket, når fronten er ved km, og uret viser tiden (Infinity = i mål). */
  at(km: number, time: number): V6OwnTimeLine[];
  /** Er der mere at fortælle senere? */
  more(km: number, time: number): boolean;
  /** Den næste melding, efter at vinderen er i mål, og hvor filmen står ved den. null = alt er fortalt. */
  next(time: number): { id: string; km: number; known_time: number } | null;
  /** Hvor filmen står, når linjen lige er sket: frontens samtidige sted og løbstiden. Vinderens linje viser løbet i mål. */
  film(line: V6OwnTimeLine): { km: number; known_time: number | null };
  /** Udbruddet og indhentningerne, dér hvor filmen skal stå for at vise dem. */
  chapters: Array<Pick<StoryLine, "kind" | "km">>;
}

/** En hændelse og det, loggen ved om, hvornår den skete. */
interface Part { line: ReportLine; km: number; known: number | null; time: number | null; reason: SplitReason | null; late: boolean; alone: boolean; at: number }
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
/** Hændelser af samme slags er én linje, når den sidste sker højst så længe efter den første ... */
const SAME_LINE_S = 120;
/** ... og når de skete højst så langt fra hinanden. Linjen siger ét sted, så det skal passe for dem alle. */
const SAME_LINE_KM = 0.5;
/** Det fronten selv passerer: linjens tid er frontens. */
const FRONT_KINDS = new Set(["formed", "climb", "gcLead", "finish", "splitTime"]);
/** Det, der sker ét sted på vejen, og som kan ske længere tilbage end de forreste. Resten er målt mellem grupper. */
const PLACED_KINDS = new Set(["formed", "attack", "split", "dropped", "caught", "joined", "crack", "incident", "climbAttack"]);
const PLACED_PHASES = new Set(["started", "failed", "dropped", "caught", "cracked", "partly"]);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const placeOf = (line: ReportLine) => line.kmTo ?? line.km;
const tenth = (km: number) => Math.round(km * 10) / 10;
const ridersOf = (line: ReportLine): string[] => ("riderIds" in line ? line.riderIds : line.rider_ids);

/**
 * Loggens rækkefølge er facit, men stedet for et split er et skøn. Det kan ligge før det sted, hvor rytterens
 * egen gruppe bliver hentet af den, han bliver sat fra. Så kører han i sin egen gruppe, til den er hentet, og
 * er derefter i den gruppe, loggen satte ham i. Før det kan han ikke være sat, så dér nævner splittet ham ikke.
 * Han får sin egen linje dér, hvor han blev hentet. Hvornår han derefter blev sat, siger loggen ikke.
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
  /** split: det sidste, der satte ham, mens han kørte foran. Det bliver fortalt, når han er hentet. */
  const held = new Map<string, Array<{ from: number; to: number; names: Set<string>; split: StoryMoment | null }>>();
  const holdOf = (rider: string, km: number) => held.get(rider)?.find((h) => km >= h.from - KM_EPS && km < h.to - KM_EPS);
  const isHeld = (rider: string, km: number, source: unknown) => holdOf(rider, km)?.names.has(String(source)) === false;
  for (const m of story.moments.filter(isSplit)) {
    if (!spans.some((s) => s.into_group_id && s.to_km != null && s.from_km < m.km && s.to_km > m.km + SAME_PLACE_KM && s.to_km < finish)) continue;
    const before = groupMembersAt(story, m.km - KM_EPS), source = m.data.source_group_id as string;
    for (const rider of m.data.rider_ids as string[]) {
      const hold = holdOf(rider, m.km);
      if (hold) {
        // Sætter hans egen gruppe ham imens, er det dét, der skete.
        hold.split = hold.names.has(source) ? null : m;
        continue;
      }
      const group = groupOfRider(before, rider);
      const caught = group && group !== source ? reaches(group, source, m.km) : null;
      if (caught) held.set(rider, [...(held.get(rider) ?? []), { from: m.km, split: m, ...caught }]);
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
  const mergedAt = (km: number, into: unknown) =>
    story.moments.find((m) => m.time_source === "event" && Math.abs(m.km - km) < SAME_PLACE_KM && m.data.into_group_id === into)?.race_time_s ?? null;
  return {
    ...story,
    group_spans: spans.map((s) => ({
      ...s, rider_ids: s.rider_ids?.filter((id) => !isHeld(id, s.from_km, s.source_group_id)),
      late_joins: [...(s.late_joins ?? []).map((j) => ({ ...j, rider_ids: j.rider_ids.filter((id) => !isHeld(id, j.km, s.source_group_id)) })),
        ...[...(joins.get(s) ?? [])].map(([km, rider_ids]) => ({ km, rider_ids }))],
    })),
    moments: story.moments.flatMap((m) => {
      if (!isSplit(m)) return [m];
      const source = m.data.source_group_id, all = m.data.rider_ids as string[];
      const later = new Map<number, string[]>();
      for (const id of all) for (const { to, split } of held.get(id) ?? []) if (split === m) later.set(to, [...(later.get(to) ?? []), id]);
      const told = new Set([...later.values()].flat());
      const rider_ids = all.filter((id) => told.has(id) || !isHeld(id, m.km, source));
      const caught = [...later].map(([km, ids]) => ({ km, time: mergedAt(km, source), rider_ids: ids }));
      return rider_ids.length ? [{ ...m, data: { ...m.data, rider_ids }, ...(caught.length ? { caught } : {}) }] : [];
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

/** Behold en afsætning i referatet, hvis det ellers kun ville forsvinde, fordi rykkene fremad blev fjernet. */
export function v6OwnTimeHighlights(story: RaceStory, cast: Cast, narrative: StoryNarrativeContext | null = null): StoryLine[] {
  const timed = v6OwnTimeStory(story);
  const highlights = curateMoments(timed, cast, undefined, narrative);
  if (!highlights.length || highlights.some((l) => l.kind === "split")) return highlights;
  // Behold mål i udvalget, så kurateringen stadig kan udelade gruppebogføring på stregen.
  const isDrop = (m: StoryMoment) => m.key === "story.split" && (num(m.data.gap_seconds) ?? 0) > 0;
  const candidates = timed.moments.filter((m) => isDrop(m) || m.key === "story.finish");
  if (!candidates.some(isDrop) || !curateMoments(story, cast, undefined, narrative).some((l) => l.kind === "split")) return highlights;
  const split = curateMoments({ ...timed, moments: candidates }, cast, 2, narrative).find((l) => l.kind === "split");
  if (!split) return highlights;
  return [...curateMoments(timed, cast, highlights.length - 1, narrative), split]
    .sort((a, b) => lineDisplayKm(a) - lineDisplayKm(b));
}

/** Længere efter fronten end dette er ingen i en etape. */
const LATEST_S = 4 * 3600;

/**
 * Din bedste på en mellemtid mellem to målinger, regnet på filmens ur. Dér har løbshistorien kun det sidst skrevne
 * hul, mens filmen kender vejen dertil, og så ville linjen og grupperne sige hver sit. Tallet er, hvor længe
 * efter fronten hans gruppe er på stedet. Har loggen målt hans gruppe på stedet, er det tal facit. Det står også,
 * når filmen ikke kender gruppens hul. Er filmen uenig med historien om, hvorvidt han er i front, kommer førerne
 * på linjen også fra filmen, så linjen ikke siger imod sig selv.
 */
function withFilmGap(line: V6SplitLine, clock: V6FilmClock, team: ReadonlySet<string>, distanceKm: number): V6SplitLine {
  if (!line.myGap || line.km >= distanceKm - SAME_PLACE_KM) return line;
  const nobody = { nameOf: () => null, rankOf: () => null, finishers: [], mine: new Set(team) };
  const first = clock.timeAt(line.km);
  const there = (time: number) => clock.groupsAt(time, nobody).find((g) => g.mine.length > 0 && (g.km ?? -1) >= line.km - KM_EPS);
  let before = first, time = first, group = there(first);
  if (!group) {
    time = first + LATEST_S;
    group = there(time);
    while (group && time - before > TIME_EPS / 2) {
      const middle = (before + time) / 2, found = there(middle);
      if (found) { time = middle; group = found; } else before = middle;
    }
  }
  if (!group || group.unmeasured) return line;
  const inFront = group.front && time === first;
  const id = line.mineIds.find((own) => group.mine.includes(own)) ?? group.mine[0];
  const own = { ...line, mineIds: [id], myGap: { gapS: time - first, inFront } };
  if (inFront === line.myGap.inFront) return own;
  const lead = clock.groupsAt(first, nobody).find((g) => g.front);
  if (!lead || (line.firstId && !lead.includesRest && !lead.riderIds.includes(line.firstId))) return line;
  const known = line.riderIds.filter((rider) => lead.riderIds.includes(rider));
  return { ...own, riderIds: [...known, ...lead.riderIds.filter((rider) => !known.includes(rider))], leaderIsPeloton: lead.peloton, leaderSize: lead.size };
}

/**
 * Hvert split, hvor gruppen tabte tid, slået op på gruppen: årsagen (null = filmen har ikke ord for den), stykkets
 * slutning og rytterne i loggens gruppe. Loggen kan skrive et split i to halvdele; det er én gruppe med én årsag.
 */
function documentedSplits(events: readonly V6ClockEvent[]): Map<string, { reason: SplitReason | null; toKm: number; riders: string[] }> {
  const out = new Map<string, { reason: SplitReason | null; toKm: number; riders: string[] }>();
  for (const e of events) {
    const p = e.params ?? {};
    const km = num(p.exact_km) ?? num(e.km);
    if (e.type !== "peloton_splits" || km == null || !((num(p.gap_seconds) ?? 0) > 0)) continue;
    const id = String(p.group_id), reason = REASONS.find((r) => r === p.cause) ?? null, half = out.get(id);
    out.set(id, {
      reason: half && half.reason !== reason ? null : reason, toKm: num(e.km) ?? km,
      riders: [...(half?.riders ?? []), ...(Array.isArray(p.rider_ids) ? p.rider_ids as string[] : [])],
    });
  }
  return out;
}

export function v6OwnTimeReport(lines: readonly ReportLine[], clock: V6FilmClock, events: readonly V6ClockEvent[] | null | undefined, distanceKm: number, ownOrders: V6OwnOrders | null = null, team: ReadonlySet<string> | null = null): V6OwnTimeReport {
  const splits = documentedSplits(events ?? []);
  const mine = new Set(lines.flatMap((l) => l.mineIds));
  const nobody = { nameOf: () => null, rankOf: () => null, finishers: [] };
  const isMeasured = ({ km, myGroupId }: V6SplitLine) => (events ?? []).some((e) => e.type === "gap_update" && e.params?.group_id === myGroupId && Math.abs((num(e.params?.exact_km) ?? num(e.km) ?? -1) - km) < SAME_PLACE_KM);
  const riderLed = (riderId: string | undefined, time: number) => riderId != null
    && clock.groupsAt(time, { ...nobody, mine: new Set([riderId]) }).some((g) => g.front && g.mine.length > 0);

  /** Loggens egen tid for hændelsen; null når den ikke kender den. */
  const ownTime = (line: ReportLine, passes: number): number | null => {
    if (line.kind === "attackStory") return line.known_time ?? line.time;
    if (line.kind === "chase8824") return line.known_time;
    if (line.kind === "climbAttack") return line.time;
    if (line.kind === "splitTime") return null;
    // Afstanden er målt, da den bageste gruppe kom frem.
    if (line.kind === "gap") return passes + Number(line.data.after);
    return line.log?.time ?? null;
  };
  const splitOf = (line: ReportLine) => (line.kind === "split" || line.kind === "dropped" ? splits.get(line.log?.groupId ?? "") : undefined);
  /** Havde rytteren din ordre om at køre i grupetto på det stykke, hvor gruppen blev sat? */
  const inGrupetto = (riderId: string, toKm: number) =>
    (ownOrders?.taskAt?.((events ?? []) as readonly TimelineEvent[], riderId, toKm) ?? ownOrders?.get(riderId)) === "grupetto";
  const reasonOf = (line: ReportLine): SplitReason | null => {
    const split = splitOf(line);
    // En blandet årsag er gruppens. Hvilken del der gjaldt en enkelt rytter, siger loggen ikke.
    if (!split?.reason || !line.mineIds.length || (split.reason === "mixed" && ridersOf(line).length < 2)) return null;
    if (split.riders.length && split.riders.every((id) => mine.has(id))) return split.reason;
    // Er andre hold med, står der aldrig en årsag, når en af dine i gruppen havde ordre om grupetto: deres ordrer er private.
    const own = [...line.mineIds, ...split.riders.filter((id) => mine.has(id))];
    const silent = !ownOrders || split.reason === "grupetto" || own.some((id) => inGrupetto(id, split.toKm));
    return silent ? null : split.reason;
  };
  /** caught: rytterne blev først hentet dér. Hvornår de derefter blev sat, siger loggen ikke, så linjen får ingen tid. */
  const partOf = (line: ReportLine, caught?: CaughtLater): Part => {
    const km = caught?.km ?? placeOf(line);
    const passes = clock.timeAt(km);
    const logged = caught ? caught.time : ownTime(line, passes);
    const own = logged == null ? null : clock.happens(km, logged);
    const known = own != null && own >= passes - IMPOSSIBLE_S ? own : null;
    const front = FRONT_KINDS.has(line.kind) || (line.kind === "survived" && km >= distanceKm - 0.01)
      || (line.kind === "incident" && riderLed(line.riderIds[0], passes));
    const time = logged == null ? (front ? passes : null) : clock.isPossible(km, logged) ? known : null;
    return { line, km, known, time: caught ? null : time, reason: reasonOf(line), late: caught != null,
      alone: line.kind === "split" && splitOf(line)?.riders.length === 1, at: Math.max(passes, known ?? -Infinity) };
  };
  /** Et split kan have satte ryttere, der først blev hentet senere. De bliver fortalt for sig. */
  const partsOf = (line: ReportLine): Part[] => {
    const caught = "log" in line ? line.log?.caught : undefined;
    if (!caught || line.kind !== "split") return [partOf(line)];
    const only = (told: (id: string) => boolean) => ({ ...line, riderIds: line.riderIds.filter(told), mineIds: line.mineIds.filter(told) });
    const then = only((id) => !caught.some((c) => c.rider_ids.includes(id)));
    return [...(then.riderIds.length ? [partOf(then)] : []), ...caught.map((c) => partOf(only((id) => c.rider_ids.includes(id)), c))];
  };

  const entries: Entry[] = [];
  lines.forEach((line, order) => {
    const base = line.kind === "splitTime" && !isMeasured(line) ? withFilmGap(line, clock, team ?? mine, distanceKm) : line;
    const parts = ("parts" in base && base.parts?.length ? base.parts : [base]).flatMap(partsOf).sort((a, b) => a.at - b.at);
    const open = new Map<string, Entry>();
    let count = 0;
    for (const part of parts) {
      const key = `${part.late}-${part.line.kind === "split" && part.line.mineIds.length ? `mine-${part.reason}` : "others"}`;
      let entry = open.get(key);
      if (!entry || part.at - entry.parts[0].at > SAME_LINE_S || entry.parts.some((p) => Math.abs(p.km - part.km) > SAME_LINE_KM + KM_EPS
        || (p.time == null) !== (part.time == null))) {
        entry = { id: count === 0 ? base.id : `${base.id}~${count}`, order, base, parts: [] };
        count += 1;
        open.set(key, entry);
        entries.push(entry);
      }
      entry.parts.push(part);
    }
  });

  const told = ({ id, base, parts }: Entry): Told => {
    const latest = parts[parts.length - 1];
    const known = latest.known == null ? null : latest.at;
    const home = base.kind === "attackStory" && base.phase === "held" && latest.km >= distanceKm - 0.01 ? base.time : null;
    const seen = { id, time: latest.time == null ? null : home ?? known ?? latest.time, known, latest: ridersOf(latest.line), alone: parts.length === 1 && latest.alone,
      reason: parts.every((p) => p.reason === latest.reason) ? latest.reason : null };
    if (!("parts" in base) || !base.parts?.length) return { ...base, ...seen };
    const of = parts.map((p) => p.line as StoryLine);
    const riderIds = [...new Set(of.flatMap(ridersOf))];
    const narratives = base.narratives?.filter((n) => n.of?.some(({ km, riderIds: named }) =>
      parts.some((p) => Math.abs(p.km - km) < KM_EPS && named.every((r) => ridersOf(p.line).includes(r)))));
    return {
      ...base, ...seen, km: latest.km, kmTo: null, span: false, count: parts.length, riderIds,
      mineIds: [...new Set(of.flatMap((l) => l.mineIds))], data: { ...base.data, riders: riderIds.length }, narratives,
    };
  };
  const film = (line: Pick<Told, "km" | "known">) => ({
    km: Math.min(distanceKm, Math.max(line.km, line.known != null ? clock.kmAt(line.known) : 0)),
    known_time: line.known,
  });
  const filmOf = (line: Told) => (line.kind === "finish" ? { km: distanceKm, known_time: null } : film({ km: placeOf(line), known: line.known }));
  const isPlaced = (line: Told) => (line.kind === "attackStory" ? PLACED_PHASES.has(line.phase)
    : line.kind === "chase8824" ? line.role !== "chase" : PLACED_KINDS.has(line.kind));
  /** Vinderen står efter alt det, der er sket, når uret viser hans tid. Det, der sker senere, kommer efter ham: uret går aldrig tilbage. */
  const orderTime = (line: Told, when: number) => (line.kind === "finish" ? Math.round(line.time ?? when) + 0.4999 : when);
  /** En målt afstand: gruppen foran var på stedet, da den bageste manglede hullet. Var den da også langt bag de forreste? */
  const bothBehind = (line: Told) => line.kind === "attackStory" && line.time != null && line.gap_seconds != null
    && clock.kmAt(line.time - line.gap_seconds) - placeOf(line) > MARK_KM;
  let clockAt = -Infinity;
  const rows = entries
    .map((entry) => {
      const line = told(entry), place = filmOf(line).km;
      return { line, place, shown: tenth(place), when: entry.parts[entry.parts.length - 1].at, late: entry.parts[0].late, order: entry.order,
        eventKm: Math.max(...entry.parts.map((p) => p.km)) };
    })
    // Løbet går kun fremad: først stedet, som det vises, så tiden.
    .sort((a, b) => a.shown - b.shown || orderTime(a.line, a.when) - orderTime(b.line, b.when)
      || (a.line.time ?? a.when) - (b.line.time ?? b.when) || Number(a.late) - Number(b.late) || a.order - b.order)
    .map((row) => {
      const { time } = row.line;
      if (time == null) return row;
      if (Math.round(time) < Math.round(clockAt)) return { ...row, line: { ...row.line, time: null }, earlier: true as const };
      clockAt = Math.max(clockAt, time);
      return row;
    })
    .map(({ line, place, shown, late, when, eventKm, ...rest }, i, all) => {
      const before = all[i - 1], joined = before?.shown === shown, placed = isPlaced(line), own = tenth(placeOf(line)), behind = tenth(shown - own);
      // Uden tid er stedet stadig loggens, men afstanden ville være filmens eget skøn. Blev rytterne først hentet, ved loggen ikke, hvor de siden blev sat.
      const timed = line.time != null, elsewhere = behind > 0 && (timed || !late);
      return { when, eventKm, line: { ...line, race: { km: shown, joined, atKm: elsewhere ? own : null, behindKm: elsewhere && timed && behind > MARK_KM && (placed || bothBehind(line)) ? behind : null, measured: !placed, home: place >= distanceKm - SAME_PLACE_KM, ...("earlier" in rest ? { earlier: true as const } : {}) } } };
    });
  // Den viste liste er altid begyndelsen af det samme referat. Der kan kun komme nye linjer efter den.
  const unread = (km: number, time: number) => rows.findIndex((r) => r.eventKm > km + KM_EPS || r.when > time + KM_EPS);

  return {
    at(km, time) {
      const next = unread(km, time);
      return rows.slice(0, next < 0 ? rows.length : next).map((r) => r.line);
    },
    more: (km, time) => unread(km, time) >= 0,
    next(time) {
      const row = rows[unread(distanceKm, time)];
      return row ? { id: row.line.id, km: distanceKm, known_time: row.when } : null;
    },
    film: filmOf,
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
 * 3A: gruppen, en linje handler om, blandt grupperne på vejen lige nu. Kun når filmen kender linjens
 * øjeblik, og gruppen er ved hændelsens sted: ellers ville markeringen pege et forkert sted hen. En angribers
 * afstand kendes først, når gruppen bagved er målt, så dér er han kørt videre fra stedet.
 */
export function v6MarkedGroup(line: V6OwnTimeLine | null | undefined, groups: readonly ReplayGroup[]): string | null {
  if (!line || (line.time == null && line.known == null) || (line.kind === "incident" && line.data.outcome === "abandoned")) return null;
  const group = groupOf(line, groups);
  if (!group || group.km == null) return group?.groupId ?? null;
  const past = group.km - placeOf(line);
  const riddenOn = past > 0 && line.kind === "attackStory" && (line.phase === "held" || line.phase === "checkpoint");
  return riddenOn || Math.abs(past) <= MARK_KM ? group.groupId : null;
}
