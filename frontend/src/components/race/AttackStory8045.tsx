// #8045 · Løbsfilmen fortæller angrebet, mens det sker: angrebet, når rytteren kører
// fra gruppen, forspringet ved motorens grænser, og om han bliver hentet, sat eller
// holder. Hver linje står på det sted (og med den løbstid), hvor motoren skrev den.
// Kilde: backend/lib/raceAttackStory8045.js (ren læser af løbsloggen, intet opfundet).
// Bag kontakten attack_story_8045 (seedet off): slukket viser filmen dagens angrebslinjer.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { attackStory8045, attackStoryLines8045, climbAttackFacts8045, climbAttackOutcomes8045, climbAttackStarts8045, descentGains8045, earlyAttackLines8045, failedClimbAttacks8045, gapParts8045, placeKm, provenClimbGains8045, startForUntimedSplit8045 } from "../../../../backend/lib/raceAttackStory8045.js";
import { fetchPlayerFeatureFlags } from "../../lib/playerFeatureFlags.js";
import type { ResultRow } from "./stagePageV2/stagePageV2Model.ts";
import { checkpointGapForRider, formatClock, groupMembersAt, groupOfRider, knownByRank, mainGroupId, type Cast, type RaceStory, type ReplayGroup, type StoryLine, type StoryNarrativeContext } from "./stagePageV2/raceStoryModel.ts";

export const ATTACK_STORY_8045_FLAG_KEY = "attack_story_8045";

export type AttackStoryPhase = "started" | "away" | "checkpoint" | "bridged" | "caught" | "dropped" | "held" | "level" | "failed" | "partly" | "cracked" | "gained";
export type AttackStoryGroup = "peloton" | "breakaway" | "group" | "chasers";

export interface AttackStoryLine {
  id: string;
  kind: "attackStory";
  phase: AttackStoryPhase;
  km: number;
  kmTo: null;
  span: false;
  time: number | null;
  known_time?: number | null;
  from_group_id?: string;
  into_group_id?: string;
  rider_ids: string[];
  mineIds: string[];
  climb_name: string | null;
  group: AttackStoryGroup | null;
  /** Hvem loggen ved sidder i gruppen, når den ikke har et eget navn som feltet eller udbruddet. */
  group_rider_ids?: string[] | null;
  group_size?: number | null;
  cause: "cracked" | "out_of_strength" | "outpaced" | "dropped" | null;
  at: "top" | "finish" | null;
  gap_seconds: number | null;
  trend: "growing" | "shrinking" | "steady" | null;
  /** Hvor få de var foran, når det forklarer, at en stor gruppe hentede dem. */
  outnumbered: number | null;
}

export function isAttackStoryLine(line: { kind: string }): line is AttackStoryLine {
  return line.kind === "attackStory";
}

/** Kun svaret true tænder. Alt andet, også en fejl eller intet svar, er slukket. */
export function attackStoryAnswer8045(flags: unknown): boolean {
  return (flags as Record<string, unknown> | null | undefined)?.[ATTACK_STORY_8045_FLAG_KEY] === true;
}

/** Kontakten for viewerens konto. */
export function useAttackStory8045Enabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let alive = true;
    fetchPlayerFeatureFlags().then((flags: Record<string, boolean>) => {
      if (alive) setEnabled(attackStoryAnswer8045(flags));
    });
    return () => { alive = false; };
  }, []);
  return enabled;
}

/** Hvordan et angreb på en stigning endte (climbAttackFacts8045). `top_km` er motorens eget sted, `log_km` vejstykkets ende. */
export interface AttackFact {
  rider_id: string; km: number; top_km: number; log_km?: number; start_km: number | null; tried: boolean; climb_name: string | null;
  result: "held" | "partly" | "failed" | "caught" | "dropped" | "cracked" | "unknown";
}
const NONE: readonly AttackFact[] = [];

/** Filmens udfald på stigningerne, til taktikfanen og Hvorfor?, så siden aldrig siger to ting. Slukket = ingen. */
export function useAttackFacts8045(timeline: unknown, profile: { climbs?: unknown; distance_km?: number | null } | null | undefined): readonly AttackFact[] {
  const on = useAttackStory8045Enabled();
  // Svarene bruger filmens tekster, så de gives først, når teksterne er hentet. Slukket hentes intet.
  const { i18n, ready } = useTranslation(on ? "raceFilm" : "races");
  const texts = ready && i18n.exists("raceFilm:why.attackFailed"); // `ready` er også sand, når hentningen fejlede: så bliver dagens svar stående
  return useMemo(() => {
    const log = timeline as { events?: unknown[] | null; timeline_version?: number | null } | null | undefined;
    if (!on || !texts || !log?.events) return NONE;
    return climbAttackFacts8045(log.events, { timelineVersion: log.timeline_version ?? null, climbs: Array.isArray(profile?.climbs) ? profile.climbs : null, distanceKm: profile?.distance_km ?? null }) as AttackFact[];
  }, [on, texts, timeline, profile]);
}

interface ClimbLike { name?: string | null; crest_km?: number | string | null; length_km?: number | string | null }

export interface AttackGroupFrame {
  km: number;
  time: number | null;
  riders: Array<{ id: string; mine: string; ref: string; mineGap?: number; refGap?: number }>;
}

/** Slutreferatet læser kun almindelige angrebslinjer. Genbrug de samme
 * startsteder uden at gøre en senere måling til en gevinst ved afsættet. */
export function attackSummaryLines(lines: StoryLine[], attacks: AttackStoryLine[]): StoryLine[] {
  const starts = attacks.filter((l) => l.phase === "started").map<StoryLine>((l) => ({
    id: l.id, kind: "attack", km: l.km, kmTo: null, span: false, time: l.time,
    count: l.rider_ids.length, riderIds: l.rider_ids, mineIds: l.mineIds, priority: 2, data: {},
  }));
  return starts.length ? [...lines, ...starts].sort((a, b) => a.km - b.km) : lines;
}

/** Hvis mellemtiden placerer en kendt angriber i den forkerte gruppe,
 * behold kun selve passageoplysningen. Ingen beregnet tid for rytteren.
 * På et bjergmål er toppens grupper resultatlisten, så de står fast. */
export function attackCheckpoints(story: RaceStory, frames: AttackGroupFrame[]): RaceStory {
  if (!frames.length) return story;
  const checkpoints = story.checkpoints.flatMap<RaceStory["checkpoints"][number]>((c) => {
    if (c.kind === "finish" || c.groups.some((g) => g.gap_source === "result")) return [c];
    const at = (time: number | null | undefined) => frames.findLast((f) => f.km < c.km
      || (f.km === c.km && (time == null || f.time == null || f.time <= time)));
    const frame = at(c.leader_time_s);
    // Er rytteren tilbage i gruppen, når DEN passerer, er mellemtiden rigtig for ham.
    if (!frame?.riders.some((r) => {
      const group = checkpointGapForRider(c, r.id);
      if (group?.group_id === r.mine) return false;
      return group?.time_s == null || at(group.time_s)?.riders.some((x) => x.id === r.id) !== false;
    })) return [c];
    return c.top?.[0]?.rider_id ? [{ ...c, groups: [], leader_group_id: null, leader_rider_ids: [] }] : [];
  });
  return { ...story, checkpoints };
}

/** Angrebets linjer for filmens referat. Ingen dokumentation giver ingen angrebslinjer. */
export function attackStoryFilmLines(events: readonly unknown[] | null | undefined, opts: {
  timelineVersion?: number | null;
  climbs?: readonly ClimbLike[] | null;
  distanceKm?: number | null;
  mine?: ReadonlySet<string>;
  onGroups?: (frame: AttackGroupFrame) => void;
} = {}): AttackStoryLine[] {
  const read = { timelineVersion: opts.timelineVersion ?? null, climbs: (opts.climbs ?? null) as unknown[] | null, distanceKm: opts.distanceKm ?? null };
  const entries = [...attackStory8045(events as unknown[] ?? [], { ...read, onGroups: opts.onGroups }), ...failedClimbAttacks8045(events as unknown[] ?? [], read),
    ...climbAttackStarts8045(events as unknown[] ?? [], read), ...climbAttackOutcomes8045(events as unknown[] ?? [], read)];
  return (attackStoryLines8045(entries) as Omit<AttackStoryLine, "mineIds">[]).map((line) => ({
    ...line,
    mineIds: line.rider_ids.filter((id) => opts.mine?.has(id)),
  }));
}

/** Afstanden undervejs og udfaldet for de tidlige angreb, som filmen allerede har en linje om. Den siger, hvem der angreb,
 * så uden den er der intet at følge. Er afstanden aldrig målt, står det, angrebet på nedkørslen gav, for enden af den. Står indhentningen der også allerede, nævner linjen kun dem, den mangler. */
export function earlyAttackFilmLines(events: readonly unknown[] | null | undefined, shown: readonly StoryLine[], opts: {
  timelineVersion?: number | null;
  climbs?: readonly ClimbLike[] | null;
  distanceKm?: number | null;
  mine?: ReadonlySet<string>;
} = {}): AttackStoryLine[] {
  const attacks = shown.filter((l) => l.kind === "attack");
  if (!attacks.length) return [];
  const entries = attackStory8045(events as unknown[] ?? [], {
    timelineVersion: opts.timelineVersion ?? null, climbs: (opts.climbs ?? null) as unknown[] | null, distanceKm: opts.distanceKm ?? null, early: true,
  });
  type EarlyLine = Omit<AttackStoryLine, "mineIds"> & { start_km: number };
  const named = (line: EarlyLine) => line.rider_ids.filter((id) => attacks.some((a) => Math.abs(a.km - line.start_km) < 0.051 && a.riderIds.includes(id)));
  const early = (earlyAttackLines8045(entries) as EarlyLine[]).filter((line) => attacks.some((a) => Math.abs(a.km - line.start_km) < 0.051 && line.rider_ids.every((id) => a.riderIds.includes(id))));
  const gains = (descentGains8045(events as unknown[] ?? [], { timelineVersion: opts.timelineVersion ?? null }) as EarlyLine[])
    // Linjen om angrebet nævner ikke ryttere, der er udgået. Så gør denne det heller ikke.
    .map((gain) => ({ ...gain, rider_ids: named(gain) }))
    .filter((gain) => gain.rider_ids.length > 0 && !early.some((line) => line.gap_seconds != null && Math.abs(line.start_km - gain.start_km) < 0.051 && line.rider_ids.some((id) => gain.rider_ids.includes(id))));
  return [...early, ...gains]
    .map((line) => {
      if (line.phase !== "caught") return line;
      const told = shown.filter((l) => (l.kind === "caught" || l.kind === "joined") && line.km >= l.km - 0.051 && line.km <= (l.kmTo ?? l.km) + 0.051);
      return { ...line, rider_ids: line.rider_ids.filter((id) => !told.some((l) => l.riderIds.includes(id))) };
    })
    .filter((line) => line.rider_ids.length)
    .map((line) => ({ ...line, mineIds: line.rider_ids.filter((id) => opts.mine?.has(id)) }));
}

/** Linjerne om vundet tid på stigningen, som loggen viser. En ordre alene er hverken et angreb eller vundet tid.
 * Fortæller angrebets forløb (`story`) allerede, hvordan det gik på den stigning, står linjen der ikke. */
export function provenGainLines<T extends { phase: string; held: boolean; riderIds: readonly string[]; km: number }>(lines: readonly T[], events: readonly unknown[] | null | undefined, opts: {
  timelineVersion?: number | null;
  climbs?: readonly ClimbLike[] | null;
  distanceKm?: number | null;
  story?: ReadonlyArray<Pick<AttackStoryLine, "phase" | "km" | "rider_ids">>;
} = {}): T[] {
  const gains = lines.filter((line) => line.phase === "outcome" && line.held);
  if (!gains.length) return [];
  const proven = provenClimbGains8045(events as unknown[] ?? [], {
    timelineVersion: opts.timelineVersion ?? null, climbs: (opts.climbs ?? null) as unknown[] | null, distanceKm: opts.distanceKm ?? null,
  });
  return gains.filter((line) => line.riderIds.every((id) => proven.some((gain) => {
    const onClimb = (km: number) => km >= gain.foot_km - 0.051 && km <= gain.crest_km + 0.051;
    return gain.rider_id === id && onClimb(line.km) && !opts.story?.some((told) => told.phase !== "started" && told.rider_ids.includes(id) && onClimb(told.km));
  })));
}

export function attackGroupsAt(story: RaceStory, groups: ReplayGroup[], frames: AttackGroupFrame[],
  km: number, time: number | null | undefined, mine: ReadonlySet<string>): ReplayGroup[] {
  const frame = frames.findLast((f) => f.km < km || (f.km === km && (time == null || f.time == null || f.time <= time)));
  // Et klik på frontens passage må heller ikke vise et senere målt hul
  // på kortet eller i gruppelisten. Tidligere kendte grupper bevares.
  const snapshot = time == null ? null : story.snapshots.findLast(s => s.km === km);
  const later = new Set(snapshot?.groups.filter(g => g.time_s != null && time != null && g.time_s > time
    && g.gap_source !== "carried").map(g => g.group_id));
  const visible = (rows: ReplayGroup[]) => later.size ? rows.filter(g => !later.has(g.groupId)) : rows;
  return visible(moveAttackers(groups, frame?.riders ?? [], groupMembersAt(story, km), km, mine));
}

type Members = ReturnType<typeof groupMembersAt>;
type ApartRider = AttackGroupFrame["riders"][number];

/** #6350: grupperne på filmens ur, som selv kender loggens split. En angriber, loggen kun kender fra sit
 * afsæt, bliver i den gruppe, han kørte fra, til afstanden er målt: ingen rytter og ingen gruppe må
 * forsvinde fra listen, fordi et hul er ukendt. Han flyttes først, når hans eget skift er sket: en anden
 * angriber længere fremme på vejen siger intet om, hvor langt han selv er. Mangler skiftet en tid,
 * gælder hans egen gruppes passage af stedet. */
export function attackGroupsNow(groups: ReplayGroup[], frames: readonly AttackGroupFrame[], { time, km, mine }: {
  time: number; km: number; mine: ReadonlySet<string>;
}): ReplayGroup[] {
  const members: Members = new Map(groups.map((g) => [g.groupId, { riders: new Set(g.riderIds), includesRest: g.includesRest ?? false }]));
  const reached = (id: string, place: number) => {
    const group = groupOfRider(members, id);
    return groups.some((g) => g.groupId === group && g.km != null && g.km >= place - 0.005);
  };
  const logged = new Map<string, ApartRider | null>();
  const now = new Map<string, ApartRider | null>();
  for (const frame of frames) {
    const riders = new Map(frame.riders.map((r) => [r.id, r]));
    for (const id of new Set([...logged.keys(), ...riders.keys()])) {
      const next = riders.get(id) ?? null, before = logged.get(id) ?? null;
      if (next?.mine === before?.mine && next?.ref === before?.ref && next?.mineGap === before?.mineGap && next?.refGap === before?.refGap) continue;
      logged.set(id, next);
      if (next && (next.mineGap == null || next.refGap == null)) continue;
      if (frame.time != null ? frame.time <= time + 0.006 : reached(id, frame.km)) now.set(id, next);
    }
  }
  return moveAttackers(groups, [...now.values()].filter((r) => r != null), members, km, mine);
}

/** Den gamle gruppevisning kender split, men ikke et selvstændigt afsæt.
 * Flyt kun en navngiven rytter, hvis gruppen på vejen modsiger stemplet. */
function moveAttackers(groups: ReplayGroup[], riders: readonly ApartRider[], members: Members, km: number, mine: ReadonlySet<string>): ReplayGroup[] {
  if (!riders.length) return groups;
  const rows = new Map(groups.map((g) => [g.groupId, g]));
  const unmeasured = new Set<string>();
  const updateGap = (id: string, gap: number | undefined) => {
    const row = rows.get(id);
    if (!row) return;
    // Rækken lover enten en føring eller et tal. Vent med begge til målingen.
    if (gap == null) { unmeasured.add(id); return; }
    rows.set(id, { ...row, front: gap === 0, gapS: gap,
      km: gap === 0 ? km : gap === row.gapS ? row.km : null });
  };
  for (const r of riders) {
    const current = groupOfRider(members, r.id);
    if (current === r.mine || !current) continue;
    const old = rows.get(current);
    if (!old) continue;
    if (old.size === 1) rows.delete(current);
    else rows.set(current, { ...old, size: old.size == null ? null : old.size - 1,
      riderIds: old.riderIds.filter((id) => id !== r.id), mine: old.mine.filter((id) => id !== r.id) });
    const next = rows.get(r.mine) ?? { groupId: r.mine, riderIds: [], mine: [], size: 0, gapS: 0, km: null, front: false, peloton: false };
    rows.set(r.mine, { ...next, size: next.size == null ? null : next.size + 1,
      riderIds: [...next.riderIds, r.id], mine: mine.has(r.id) ? [...next.mine, r.id] : next.mine });
    updateGap(r.mine, r.mineGap);
    updateGap(r.ref, r.refGap);
  }
  const corrected = [...rows.values()].filter((g) => !unmeasured.has(g.groupId));
  const main = mainGroupId(corrected.map((g) => ({ group_id: g.groupId, size: g.size,
    includes_rest: members.get(g.groupId)?.includesRest ?? false, gap_s: g.gapS })));
  return corrected.map((g) => ({ ...g, peloton: g.groupId === main }));
}

// Før curateMoments samler højdepunkter, kender vi stadig handlingens art,
// ryttere og eget ur. En beregnet førertid er ikke en del af dens identitet.
export function attackReportSource(story: RaceStory, attack: readonly AttackStoryLine[], events: StoryNarrativeContext["events"] = []): RaceStory {
  // raceStory bruger nul som sorteringsnøgle, også når stedet mangler.
  // Hvert ægte nulpunkt kan kun dokumentere én linje i det almindelige referat.
  const atZero = (events ?? []).filter((e) => e?.type === "finale_attack" && placeKm(e) === 0);
  const retired = new Map<string, { km: number; time: number | null }>();
  for (const e of events ?? []) {
    if (e?.type !== "outside_time_limit" && !(e?.type === "incident" && e.params?.outcome === "abandoned")) continue;
    const km = placeKm(e);
    if (!Number.isFinite(km) || km < 0) continue;
    const ids = e.params?.rider_ids;
    for (const id of [e.params?.rider_id, ...(Array.isArray(ids) ? ids : [])]) {
      if (typeof id !== "string") continue;
      const time = typeof e.params?.exact_time === "number" ? e.params.exact_time : null;
      const prev = retired.get(id);
      if (!prev || km < prev.km || (km === prev.km && (time ?? -1) < (prev.time ?? -1))) retired.set(id, { km, time });
    }
  }
  const moments = story.moments.map<RaceStory["moments"][number]>((m) => {
    if (!retired.size || m.key !== "story.finale_attack" || !Array.isArray(m.data.rider_ids)) return m;
    const km = placeKm({ params: m.data, km: m.recorded_km ?? m.km });
    const active = m.data.rider_ids.filter((id) => {
      const end = retired.get(id);
      return !end || km < end.km || (km === end.km && end.time != null
        && m.time_source === "event" && m.race_time_s != null && m.race_time_s < end.time);
    });
    if (active.length === m.data.rider_ids.length) return m;
    return { ...m, data: { ...m.data, rider_id: undefined, rider_ids: active } };
  }).filter((m) => {
    const split = m.key === "story.split";
    const km = placeKm({ params: m.data, km: m.recorded_km ?? m.km });
    const time = m.time_source === "leader_line" ? null : m.race_time_s;
    if (m.key === "story.groups_joined") {
      return !attack.some((a) => (a.phase === "caught" || a.phase === "bridged") && a.km === km && a.time === time
        && a.from_group_id === m.data.group_id && a.into_group_id === m.data.into_group_id)
        // Fortæller forløbet ikke en indhentning på selve målstregen, kom rytteren i mål før gruppen.
        && !(km === story.distance_km && Array.isArray(m.data.rider_ids) && m.data.rider_ids.length > 0
          && m.data.rider_ids.every((id) => attack.some((a) => a.phase === "started" && a.rider_ids.includes(id as string))));
    }
    if (m.key === "story.finale_attack") {
      if (Array.isArray(m.data.rider_ids) && !m.data.rider_ids.length) return false;
      if (m.data.kind === "carried_gap_held") return false;
      if (!Number.isFinite(km) || km < 0 || (story.distance_km != null && km > story.distance_km)) return false;
      if (km === 0) {
        const index = atZero.findIndex((e) => {
          const p = e?.params;
          if (!p || p.kind !== m.data.kind || p.direction !== m.data.direction || p.exact_time !== m.data.exact_time
            || p.exact_km !== m.data.exact_km || p.group_id !== m.data.group_id) return false;
          const riders = new Set([...(Array.isArray(p.rider_ids) ? p.rider_ids : []), p.rider_id].filter(Boolean));
          const named = m.data.rider_ids;
          return Array.isArray(named) && named.length === riders.size && named.every((id) => riders.has(id));
        });
        if (index < 0) return false;
        atZero.splice(index, 1);
      }
      if (m.data.direction === "descent" || (m.data.kind != null && m.data.kind !== "late_attack")) return true;
    } else if (!split || Number(m.data.gap_seconds) > 0) return true;
    const ids: unknown[] = Array.isArray(m.data.rider_ids) ? m.data.rider_ids : [m.data.rider_id];
    if (!ids.length) return true;
    if (split && time == null && ids.every((id) => {
      const start = startForUntimedSplit8045({ km, params: m.data }, id, events ?? []);
      return start && attack.some((a) => a.phase === "started" && a.km === km && a.time === Number(start.params.exact_time)
        && typeof id === "string" && a.rider_ids.includes(id));
    })) return false;
    return !attack.some((a) => (a.phase === "started" || (split && a.phase === "away"))
      && a.km === km && a.time === time && ids.every((id) => typeof id === "string" && a.rider_ids.includes(id)));
  // Ingen angriber og vinder tid i samme øjeblik, heller ikke på en nedkørsel: hullet står ved næste måling.
  }).map((m) => m.key === "story.finale_attack" && m.data.direction === "descent"
    ? { ...m, data: { ...m.data, gained_seconds: undefined } } : m);
  return { ...story, moments };
}

type FilmLine = { kind: string; km: number; kmTo?: number | null; time?: number | null; known_time?: number | null };

export function atAttackCursor<T extends FilmLine>(lines: T[], selected: Pick<AttackStoryLine, "km" | "known_time"> | null): T[] {
  const time = selected?.known_time;
  if (!selected || time == null) return lines;
  return lines.filter((line) => (line.kmTo ?? line.km) !== selected.km
    || (line.known_time ?? line.time ?? Infinity) <= time);
}

/**
 * Referatets linjer i rutens rækkefølge, som v6ReportLines: løbshistoriens linjer og
 * mellemtider flettes med angreb efter km, observationstid og linjens egen tid. Målet står sidst.
 */
export function reportLinesWithAttackStory<T extends FilmLine>(story: readonly T[], attack: readonly AttackStoryLine[]): Array<T | AttackStoryLine> {
  if (!attack.length) return [...story];
  return [...story, ...attack]
    .map((line, i) => ({ line, i }))
    .sort((a, b) => (a.line.kmTo ?? a.line.km) - (b.line.kmTo ?? b.line.km)
      || Number(a.line.kind === "finish") - Number(b.line.kind === "finish")
      || (a.line.known_time ?? a.line.time ?? -1) - (b.line.known_time ?? b.line.time ?? -1)
      || (a.line.time ?? -1) - (b.line.time ?? -1)
      || a.i - b.i)
    .map(({ line }) => line);
}

/** Mærket ved dine ryttere, ens på alle linjer i referatet med angrebets forløb (TASTE: ingen små versaler). */
export const OWN_MARK_8045 = "rounded-cz bg-cz-1 px-1.5 py-0.5 text-xs font-semibold text-cz-body";

type StoryCast = Pick<Cast, "nameOf" | "mine"> & Partial<Pick<Cast, "rankOf">> & { teamOf?: (id: string) => string | null };

type FilmResult = ResultRow & { team?: { id?: string; name?: string | null } | null };

/** Holdoplysningen skal tilhøre samme rytter og etape som hændelsen. */
export function attackTeams(rows: readonly FilmResult[], stage: number, stageRace: boolean) {
  const names = new Map<string, string | null>();
  for (const row of rows) {
    if ((row.stage_number ?? 1) !== stage) continue;
    if (row.result_type !== "stage" && (stageRace || row.result_type !== "gc")) continue;
    const id = row.rider_id;
    const team = row.team ?? row.rider?.team;
    const name = row.team_name?.trim() || (team?.id && team.id === row.team_id ? team.name?.trim() : null);
    if (!id || !name) continue;
    names.set(id, names.has(id) && names.get(id) !== name ? null : name);
  }
  return (id: string) => names.get(id) ?? null;
}

/** Kun rækkefølgen i hændelsen er kendt her. Slutplaceringen er stadig ukendt. */
function participants(ids: readonly string[], mine?: ReadonlySet<string>) {
  const all = [...new Set(ids)];
  const own = all.filter((id) => mine?.has(id));
  const others = all.filter((id) => !mine?.has(id));
  return { shown: [...own, ...others.slice(0, 3)], rest: others.slice(3) };
}

export function riderNames(ids: readonly string[], cast: Pick<Cast, "nameOf"> & { mine?: ReadonlySet<string> }, t: TFunction): string {
  const { shown, rest } = participants(ids, cast.mine);
  const names = shown.map((id) => cast.nameOf(id) || t("raceFilm:attackStory.aRider"));
  if (rest.length) return t("raceFilm:attackStory.names.more", { list: names.join(", "), count: rest.length });
  if (names.length <= 1) return names[0] ?? t("raceFilm:attackStory.aRider");
  return t("raceFilm:attackStory.names.list", { list: names.slice(0, -1).join(", "), last: names[names.length - 1] });
}

/** "48 sekunder", "1 minut og 5 sekunder", "12 minutter og 4 sekunder" (fulde ord). */
export function gapWords(seconds: number, t: TFunction): string {
  const { minutes, seconds: rest } = gapParts8045(seconds);
  const sec = rest === 1 ? t("raceFilm:attackStory.gap.second") : t("raceFilm:attackStory.gap.seconds", { count: rest });
  if (minutes === 0) return sec;
  const min = minutes === 1 ? t("raceFilm:attackStory.gap.minute") : t("raceFilm:attackStory.gap.minutes", { count: minutes });
  return rest === 0 ? min : t("raceFilm:attackStory.gap.join", { minutes: min, seconds: sec });
}

/** Den fulde tekstnøgle for linjen (én eller flere ryttere). */
export function attackStoryCopyKey(line: Pick<AttackStoryLine, "phase" | "cause" | "at" | "trend" | "climb_name" | "rider_ids">): string {
  const n = line.rider_ids.length > 1 ? "many" : "one";
  const base = "raceFilm:attackStory";
  switch (line.phase) {
    case "checkpoint": return `${base}.checkpoint.${line.trend ?? "first"}.${n}`;
    case "dropped": return `${base}.dropped.${line.cause ?? "outpaced"}.${n}`;
    case "held": return `${base}.held.${line.at ?? "finish"}.${n}`;
    case "failed": return `${base}.failed.${line.climb_name ? "climb" : "road"}.${n}`;
    case "cracked": return `${base}.cracked.${line.cause === "dropped" ? "dropped" : "only"}.${n}`;
    case "level": return `${base}.level.${line.at ?? "finish"}.${n}`;
    case "caught": return `${base}.${line.at === "finish" ? "caughtFinish" : "caught"}.${n}`;
    default: return `${base}.${line.phase}.${n}`;
  }
}

/** "gruppen omkring Costa og Ruiz": de samme to navne som i filmens gruppeliste, så spilleren kan finde gruppen dér. */
function groupText(line: AttackStoryLine, cast: StoryCast, t: TFunction): string {
  if (!line.group) return "";
  const ids = line.group === "group" ? (line.group_rider_ids ?? []).filter((id) => !line.rider_ids.includes(id)) : [];
  const names = knownByRank(ids, cast).slice(0, 2).map((id) => cast.nameOf(id) as string);
  if (!names.length) return t(`raceFilm:attackStory.group.${line.group}.${line.rider_ids.length > 1 ? "many" : "one"}`);
  // Sætningerne om at blive sat og at køre væk handler om en gruppe, også når den kun er på én.
  if (ids.length === 1 && line.group_size === line.group_rider_ids?.length && line.phase !== "dropped" && line.phase !== "away") return names[0];
  return t("raceFilm:attackStory.group.named", {
    names: names.length > 1 ? t("raceFilm:attackStory.names.list", { list: names[0], last: names[1] }) : names[0],
  });
}

export function attackStoryText(line: AttackStoryLine, cast: StoryCast, t: TFunction): string {
  const many = line.rider_ids.length > 1;
  if (line.phase === "started" && !line.climb_name) {
    const count = line.rider_ids.length;
    const names = many ? t("stagePageV2.story.group.riders", { count }) : riderNames(line.rider_ids, cast, t);
    return t("stagePageV2.story.line.attack", { names, count });
  }
  const group = groupText(line, cast, t);
  const text = t(attackStoryCopyKey(line), {
    rider: many ? "" : riderNames(line.rider_ids, cast, t),
    riders: t("stagePageV2.story.group.riders", { count: line.rider_ids.length }),
    climb: line.climb_name ?? t("raceFilm:attackStory.climb"),
    group,
    gap: line.gap_seconds != null ? gapWords(line.gap_seconds, t) : "",
  });
  if (line.phase !== "caught" || !line.outnumbered) return text;
  return `${text} ${t(`raceFilm:attackStory.caughtWhy.${line.outnumbered === 1 ? "alone" : "few"}`, { count: line.outnumbered })}`;
}

/** Hændelsen hopper i filmen. Navnelistens egen kontrol ændrer kun listen. */
export default function AttackStoryReportLine({ line, current, cast, kmLabel, onJump }: {
  line: AttackStoryLine;
  current: boolean;
  cast: StoryCast;
  kmLabel: string;
  onJump: () => void;
}) {
  const { t } = useTranslation(["races", "raceFilm"]);
  const { shown, rest } = participants(line.rider_ids, cast.mine);
  const many = line.rider_ids.length > 1;
  // Mærket "Dig" står lige efter sætningen, som på filmens andre linjer. I navnelisten er dine egne fremhævet med skriften.
  const rider = (id: string) => {
    const team = cast.teamOf?.(id);
    return (
      <span key={id} className="flex flex-wrap items-baseline gap-x-1.5">
        {many && <span className={cast.mine.has(id) ? "font-semibold" : undefined}>{cast.nameOf(id) || t("raceFilm:attackStory.aRider")}</span>}
        {team && <span className="text-xs text-cz-2">{team}</span>}
      </span>
    );
  };
  return (
    <li className={current ? "bg-cz-subtle" : ""}>
      <button
        type="button"
        onClick={onJump}
        aria-current={current ? "step" : undefined}
        data-film-line={`attack-story-${line.phase}`}
        className="grid min-h-11 w-full grid-cols-[72px_minmax(0,1fr)] gap-2.5 border-t border-cz-border px-1 py-2 text-left hover:bg-cz-subtle"
      >
        <span className="flex flex-col font-data text-xs font-semibold tabular-nums text-cz-1">
          <span>{kmLabel}</span>
          {line.time != null && <span className="font-normal text-cz-3">{formatClock(line.time)}</span>}
        </span>
        <span className="text-sm text-cz-1 [overflow-wrap:anywhere]">
          {attackStoryText(line, cast, t)}
          {line.mineIds.length > 0 && <>{" "}<span className={OWN_MARK_8045}>{t("stagePageV2.story.you")}</span></>}
          {shown.map(rider)}
        </span>
      </button>
      {rest.length > 0 && (
        <details className="ps-[86px] pe-1 text-sm text-cz-1 [overflow-wrap:anywhere]">
          <summary className="min-h-11 cursor-pointer py-3 font-semibold hover:bg-cz-subtle">
            {t("raceFilm:attackStory.names.more", { list: "", count: rest.length }).trim()}
          </summary>
          <div className="pb-2">{rest.map(rider)}</div>
        </details>
      )}
    </li>
  );
}
