#!/usr/bin/env node
// #9634 history backfill: team exits that happened before the game logged them.
//
// The ownership log (rider_ownership_events) started 18/08 (#3582), and team exits
// (release, retirement) are only logged since the trigger trg_record_rider_team_exit
// went live on 19/10 10:48 UTC (#6504). A rider who left a team before that has no
// exit event, so his history stops at the last team he joined.
//
// Gap = a stay on a team (from an arrival: ownership event, paid auction, accepted
// transfer or swap, signed academy intake) that ended without an exit event from
// that team: either he is no longer on his last team (and has no pending
// delivery), or he arrived at another team later. The next arrival bounds the
// window. If that next arrival is a direct sale by the old team, the missing row
// is a trade, not an exit: counted as "direct_trade" and never written.
//
// For each gap the script looks for the moment he left, from evidence only:
//   - the rider snapshot of 23/08 17:14 UTC (cutover_3645_backup_20260823, one hour
//     before the S2->S3 season change): team, contract end and retirement notice;
//   - the season changes in admin_log (start and finish of each run);
//   - the #5864 run of 6/10 21:40 UTC (private dry-run list, --evidence-5864);
//   - academy decisions with status 'released' (academy_graduation.resolved_at);
//   - race results: the last result for the old team, the first for another team;
//   - the training log (rider_training_scores, from 15/9): a day for the old team
//     moves the window's start to that day, a day for another team ends the
//     stay by the end of that day; a day without training proves nothing;
//   - contract_expired_release messages: the season change and #5864 sent one to
//     the user owning the team about that exact rider (related_id); frozen teams
//     were not released at all (admin_log team_frozen / team_unfrozen history);
//   - the current team's acquired_at (he left the old team before that).
//
// Levels (meta.level on the written row, which is always meta.reconstructed = true):
//   documented  a record names the moment: the #5864 run (list + issue log) or an
//               academy decision 'released'.
//   rule        on the team at 23/08 17:14 with a contract (or retirement notice)
//               ending in season 2: the S2->S3 change released him an hour later.
//   season      the season change where his contract (23/08 snapshot) ended, or the
//               only season change in the window; a manual release shortly before
//               cannot be ruled out, so the window is kept in meta.
//   messaged    a release message dates a row that had no date (or another one):
//               reason release, at the run that sent it. A documented, rule or
//               season row that the message confirms keeps its level and gets the
//               message as evidence; a message the window contradicts is
//               conflicting_dates.
//   rule_unconfirmed  a rule row without a release message: not written by default.
//               Season rows without one keep their level and are marked no_message.
//   training_trail  no single release point, but the training log shows his last
//               day on the team: that day and the window are listed, with no
//               reason and no date to write, until the owner decides.
//   unknown     no single release point and no training trail, or a documented
//               date contradicted by a later race or training day for the old team
//               (conflicting_dates): nothing is written, listed for the owner.
//   direct_trade  the next arrival is a direct sale by the old team (a missing
//               trade row, not an exit): counted, never written.
//
// Usage:
//   infisical run --env=prod -- node scripts/backfill-9634-ownership-exits.mjs --evidence-5864 <dry-run.json>
//   ... --apply --archive <file.json> [--levels documented,rule]   (owner go per step only)
//
// Dry-run is the DEFAULT and writes nothing. --apply needs --archive (rule 38) and
// writes only the levels named (default documented,rule). Idempotent: every row has
// idempotency_key 9634:exit:<rider>:<team>:<arrival>; keys already present are skipped
// (read first, then insert; a racing duplicate, 23505, is skipped row by row). The
// index is partial, so ON CONFLICT via PostgREST is not used (42P10).

import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export const EXIT_TRIGGER_AT = "2026-10-19T10:48:35Z";
export const SNAPSHOT_AT = "2026-08-23T17:14:18Z";
export const RUN_5864_AT = "2026-10-06T21:40:00Z";
export const DEFAULT_LEVELS = ["documented", "rule"];
// First season change whose contract release also reached academy and youth (#5864, #6309).
export const YOUTH_RELEASE_FROM = "2026-10-25T00:00:00Z";

const ms = (v) => (v == null ? null : Date.parse(v));
const iso = (n) => (n == null ? null : new Date(n).toISOString());
const int = (v) => (v == null || v === "" ? null : Number(v));

// A logged exit up to this long after the next arrival still belongs to the stay
// (an auction ends, then the move and its event follow).
const DAY_MS = 24 * 60 * 60 * 1000;
const EXIT_SLACK_MS = DAY_MS;
const COPENHAGEN_DAY_LEAD_MS = 2 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * PURE. Every stay on a team that ended without an exit event: not only the last
 * team, but each team he left before arriving somewhere else (#9634).
 * Consecutive arrivals on the same team are one stay (an auction and its event,
 * a deferred delivery), and the stay starts at the latest of them (conservative).
 * A stay whose next arrival is a direct sale by that team (transfer, swap or the
 * team's own auction) is kind "direct_trade": a missing trade row, never written.
 * @returns {Array<{ rider, arrival, kind: "gap" | "direct_trade" }>}
 */
export function findGaps({ riders, arrivals, events }) {
  const byRider = new Map();
  for (const a of arrivals) {
    if (!a.team_id || a.at == null) continue;
    if (!byRider.has(a.rider_id)) byRider.set(a.rider_id, []);
    byRider.get(a.rider_id).push(a);
  }
  const exitsFrom = new Map();
  for (const e of events) {
    if (!e.from_team_id) continue;
    const key = `${e.rider_id}|${e.from_team_id}`;
    if (!exitsFrom.has(key)) exitsFrom.set(key, []);
    exitsFrom.get(key).push(ms(e.occurred_at));
  }
  const gaps = [];
  for (const rider of riders) {
    const list = (byRider.get(rider.id) ?? []).slice().sort((a, b) => ms(a.at) - ms(b.at));
    const stays = [];
    for (const a of list) {
      const last = stays[stays.length - 1];
      if (last && last.team_id === a.team_id) { last.arrivals.push(a); continue; }
      stays.push({ team_id: a.team_id, arrivals: [a] });
    }
    stays.forEach((stay, i) => {
      const next = stays[i + 1] ?? null;
      const latest = stay.arrivals[stay.arrivals.length - 1];
      if (!next && (rider.team_id === stay.team_id || rider.pending_team_id)) return;
      const startMs = ms(latest.at);
      const endMs = next ? ms(next.arrivals[0].at) + EXIT_SLACK_MS : Infinity;
      const logged = (exitsFrom.get(`${rider.id}|${stay.team_id}`) ?? []).some((t) => t >= startMs && t <= endMs);
      if (logged) return;
      const arrival = { ...latest, next_at: next ? next.arrivals[0].at : null };
      const sold = next && next.arrivals.some((n) => n.seller_team_id && n.seller_team_id === stay.team_id);
      gaps.push({ rider, arrival, kind: sold ? "direct_trade" : "gap" });
    });
  }
  return gaps;
}

/**
 * PURE. The exit of one gap, from the evidence. Never guesses: without a single
 * release point that fits, the level is "unknown" and no row is proposed.
 */
export function classifyExit(args) {
  const exit = classifyFromRecords(args);
  const { messages = null, oldTeamUserId = null, arrival, transitions } = args;
  // null = message evidence not loaded (unit tests of the other rules). The script
  // always loads it (classifyAll passes an array).
  if (messages == null) return exit;
  if (exit.why === "window_empty" || exit.why === "conflicting_dates" || exit.level === "direct_trade") return exit;

  // contract_expired_release goes to the user who owns the team, about one rider
  // (related_id = metadata.riderId on every evening that matters). The season
  // change and #5864 sent it to every non-AI team with a user; frozen teams were
  // not released at all. So a message is direct evidence of reason and time.
  const arrivedAt = ms(arrival.at);
  const stayEnd = Math.min(arrival.next_at ? ms(arrival.next_at) : Infinity, ms(EXIT_TRIGGER_AT));
  const mine = oldTeamUserId
    ? messages.filter((m) => m.user_id === oldTeamUserId && ms(m.created_at) >= arrivedAt && ms(m.created_at) < stayEnd)
    : [];
  if (mine.length === 0) {
    // A missing message never moves a date. It only marks the row; a rule row
    // without one is not written by default.
    if (exit.occurred_at && (exit.level === "rule" || exit.level === "season")) {
      return { ...exit, level: exit.level === "rule" ? "rule_unconfirmed" : exit.level, no_message: true,
        evidence: [...exit.evidence, "no_release_message"] };
    }
    return exit;
  }
  const strip = ({ reason: _r, occurred_at: _o, ...rest }) => rest;
  if (mine.length > 1) {
    return { ...strip(exit), level: "unknown", why: "several_release_messages",
      evidence: [...exit.evidence, ...mine.map((m) => `contract_expired_release:${m.id}`)] };
  }
  const m = mine[0];
  const at = ms(m.created_at);
  // The release itself is the run that sent the message: the season change (or
  // #5864) it belongs to, if it was sent within an hour after that run started.
  const run = (transitions ?? []).find((t) => at >= ms(t.started_at) && at <= ms(t.started_at) + HOUR_MS);
  const releaseAt = run ? run.started_at
    : at >= ms(RUN_5864_AT) && at <= ms(RUN_5864_AT) + HOUR_MS ? RUN_5864_AT : m.created_at;
  const evidence = [...exit.evidence, `contract_expired_release:${m.id}`];
  if (ms(releaseAt) < ms(exit.window.from) || ms(releaseAt) > ms(exit.window.to)) {
    return { ...strip(exit), level: "unknown", why: "conflicting_dates", evidence };
  }
  if (exit.occurred_at && Math.abs(ms(exit.occurred_at) - ms(releaseAt)) < HOUR_MS
    && ["documented", "rule", "season"].includes(exit.level)) {
    return { ...exit, message_id: m.id, evidence };
  }
  const { why: _w, ...rest } = exit;
  return { ...rest, level: "messaged", reason: "release", occurred_at: releaseAt, message_id: m.id, evidence };
}

function classifyFromRecords({ rider, arrival, snapshot, transitions, list5864, results, graduationReleases,
  oldTeamIsAi = false, training = [], frozenEvents = [] }) {
  const oldTeam = arrival.team_id;
  const arrivedAt = ms(arrival.at);
  const evidence = [`arrival:${arrival.source}:${arrival.at}`];

  let from = arrivedAt;
  let to = ms(EXIT_TRIGGER_AT);
  // He was on another team from his next arrival on: the stay ended before it.
  const nextAt = arrival.next_at ? ms(arrival.next_at) : Infinity;
  if (nextAt < to) { to = nextAt; evidence.push(`next_arrival:${arrival.next_at}`); }
  // The 23/08 snapshot speaks about this stay only if the stay covered 23/08.
  const snapInStay = snapshot && arrivedAt < ms(SNAPSHOT_AT) && nextAt > ms(SNAPSHOT_AT);
  const snapOnTeam = snapInStay && snapshot.team_id === oldTeam && !snapshot.is_retired;
  if (snapInStay) {
    if (snapOnTeam) { from = Math.max(from, ms(SNAPSHOT_AT)); evidence.push("snapshot_23_08:on_team"); }
    else { to = Math.min(to, ms(SNAPSHOT_AT)); evidence.push("snapshot_23_08:not_on_team"); }
  }
  for (const r of results ?? []) {
    const at = ms(r.imported_at);
    if (at >= nextAt) continue; // a later stay, possibly on the same team again
    if (r.team_id === oldTeam && at > from) from = at;
    if (r.team_id && r.team_id !== oldTeam && at > arrivedAt && at < to) to = at;
  }
  // The training log (from 15/9) records the team each day. A day for the old
  // team: on it at some time that day (start of day, the safe bound). A day for
  // another team: off the old team by the end of that day. A day WITHOUT training
  // proves nothing (there are such days around season changes).
  // tick_date is the Copenhagen day: its tick starts writing at 22:00 UTC the
  // evening before (CEST), so the day starts 2 hours before 00:00 UTC. That
  // earlier start is the safe bound in both summer and winter time.
  let lastTraining = null;
  for (const t of training ?? []) {
    const dayStart = ms(`${t.tick_date}T00:00:00Z`) - COPENHAGEN_DAY_LEAD_MS;
    if (dayStart >= nextAt) continue;
    if (t.team_id === oldTeam) {
      if (dayStart + DAY_MS <= arrivedAt) continue; // an earlier stay on the same team
      if (dayStart > from) from = dayStart;
      if (!lastTraining || t.tick_date > lastTraining) lastTraining = t.tick_date;
    } else if (t.team_id && dayStart > arrivedAt) {
      to = Math.min(to, ms(`${t.tick_date}T00:00:00Z`) + DAY_MS - 1); // end of the UTC day: later, so safe
    }
  }
  if (lastTraining) evidence.push(`last_training_on_team:${lastTraining}`);
  if (arrival.next_at == null && rider.team_id && rider.acquired_at && ms(rider.acquired_at) > arrivedAt) {
    to = Math.min(to, ms(rider.acquired_at));
  }
  if (from > arrivedAt) evidence.push(`last_seen_on_team:${iso(from)}`);
  const window = { from: iso(from), to: iso(to) };
  // #7246 shape: the contract he left with, when the 23/08 snapshot knows it.
  const contractEnd = snapOnTeam ? int(snapshot.contract_end_season) : null;
  const base = { rider_id: rider.id, from_team_id: oldTeam, arrival_at: arrival.at, window, evidence,
    contract_end_season: contractEnd };
  // An exit we cannot date to one release point, but the training log shows his
  // last day on the team: its own level with that day and the window. No reason
  // and no occurred_at, so it is never written until the owner decides how.
  const trailOr = (u) => (lastTraining
    ? { ...u, level: "training_trail", last_training_on_team: lastTraining }
    : u);

  if (to <= from) return { ...base, level: "unknown", why: "window_empty" };

  // A documented moment must lie after everything that shows him still on the team.
  // A later race for the old team contradicts it: then no date is trusted.
  const grad = (graduationReleases ?? []).find((g) => g.team_id === oldTeam
    && ms(g.resolved_at) >= arrivedAt && ms(g.resolved_at) <= to);
  if (grad) {
    if (ms(grad.resolved_at) < from) {
      return { ...base, level: "unknown", why: "conflicting_dates",
        evidence: [...evidence, `academy_graduation_released:${grad.id}`] };
    }
    return { ...base, level: "documented", reason: "release", occurred_at: grad.resolved_at,
      evidence: [...evidence, `academy_graduation_released:${grad.id}`] };
  }

  const in5864 = list5864?.get(rider.id) === oldTeam;
  const at5864 = ms(RUN_5864_AT);
  if (in5864 && at5864 > arrivedAt && at5864 < to && at5864 <= from) {
    return { ...base, level: "unknown", why: "conflicting_dates", evidence: [...evidence, "run_5864_list"] };
  }
  if (in5864 && at5864 > from && at5864 < to) {
    return { ...base, level: "documented", reason: "release", occurred_at: RUN_5864_AT,
      evidence: [...evidence, "run_5864_list"] };
  }

  const points = transitions.filter((t) => ms(t.started_at) > from && ms(t.started_at) < to);
  const ces = snapOnTeam ? int(snapshot.contract_end_season) : null;
  const notice = snapOnTeam ? int(snapshot.retirement_notice_after_season) : null;
  // Who a season change's contract release reached: seniors on manager teams only.
  // Academy and youth were left on the team until #5864 (first season change that
  // releases them: 4->5 on 25/10, after the trigger); AI contracts are renewed
  // automatically (ai_contract_auto_renewal, #1150), so no season change is
  // taken as the release from an AI team (conservative: also before 23/08).
  // The 23/08 snapshot has no squad, so is_academy decides; a rider who arrived by
  // academy intake and is not in the snapshot may still be youth.
  const possibleYouth = snapOnTeam ? String(snapshot.is_academy) === "true" : arrival.source === "academy";
  // Frozen teams were outside the contract release (.eq("team.is_frozen", false)
  // in contractExpiryRelease on 23/8, 27/9 and 6/10): the admin_log freeze
  // history (team_frozen / team_unfrozen) says whether the team was frozen then.
  const frozenAt = (when) => {
    let state = false;
    for (const f of (frozenEvents ?? []).slice().sort((a, b) => ms(a.at) - ms(b.at))) {
      if (ms(f.at) <= when) state = f.frozen;
    }
    return state;
  };
  const contractReleaseReaches = (t) => {
    if (oldTeamIsAi) return false;
    if (possibleYouth && ms(t.started_at) < ms(YOUTH_RELEASE_FROM)) return false;
    if (frozenAt(ms(t.started_at))) {
      const tag = `team_frozen_at_change:${t.from_season}->${t.to_season}`;
      if (!evidence.includes(tag)) evidence.push(tag);
      return false;
    }
    return true;
  };
  if (possibleYouth) evidence.push("youth_or_academy");
  if (oldTeamIsAi) evidence.push("ai_team");

  const s2 = transitions.find((t) => t.from_season === 2);
  if (snapOnTeam && s2 && points.includes(s2) && !in5864) {
    // contract_expiry_release runs before retirement_release in the season change.
    if (ces != null && ces <= 2 && contractReleaseReaches(s2)) {
      return { ...base, level: "rule", reason: "release", occurred_at: s2.started_at,
        evidence: [...evidence, `season_change:${s2.from_season}->${s2.to_season}`, `contract_end:${ces}`, `notice:${notice}`] };
    }
    if (notice != null && notice <= 2 && !(ces != null && ces <= 2) && contractReleaseReaches(s2)) {
      return { ...base, level: "rule", reason: "retirement", occurred_at: s2.started_at,
        evidence: [...evidence, `season_change:${s2.from_season}->${s2.to_season}`, `contract_end:${ces}`, `notice:${notice}`] };
    }
  }

  // On the team at 23/08 with a known contract end: the season change of that season
  // is the one that releases him (an extension would move the release past 19/10,
  // where the trigger logs it). A manual release before it cannot be ruled out, so
  // this is "season", not "rule".
  if (snapOnTeam && ces != null && ces > 2 && !in5864) {
    const t = points.find((p) => p.from_season === ces);
    if (t && contractReleaseReaches(t)) {
      return { ...base, level: "season", reason: "release", occurred_at: t.started_at,
        evidence: [...evidence, `season_change:${t.from_season}->${t.to_season}`, `contract_end:${ces}`] };
    }
  }

  if (points.length === 1 && !in5864) {
    const t = points[0];
    let reason = null;
    if (snapOnTeam && ces === t.from_season && contractReleaseReaches(t)) reason = "release";
    else if (snapOnTeam && notice === t.from_season && contractReleaseReaches(t)) reason = "retirement";
    else if (!snapOnTeam && !rider.is_retired && contractReleaseReaches(t)) reason = "release";
    if (reason) {
      return { ...base, level: "season", reason, occurred_at: t.started_at,
        evidence: [...evidence, `season_change:${t.from_season}->${t.to_season}`] };
    }
    return trailOr({ ...base, level: "unknown", why: "reason_unknown" });
  }
  return trailOr({ ...base, level: "unknown", why: points.length ? "several_release_points" : "no_release_point" });
}

/** PURE. The row to insert for a classified exit. */
export function exitRow(exit, rider) {
  return {
    rider_id: exit.rider_id,
    rider_firstname: rider.firstname ?? null,
    rider_lastname: rider.lastname ?? null,
    from_team_id: exit.from_team_id,
    to_team_id: null,
    reason: exit.reason,
    related_entity_type: "season",
    actor_type: "migration",
    occurred_at: exit.occurred_at,
    idempotency_key: `9634:exit:${exit.rider_id}:${exit.from_team_id}:${exit.arrival_at}`,
    meta: { reconstructed: true, issue: 9634, level: exit.level, window: exit.window, evidence: exit.evidence,
      ...(exit.contract_end_season != null ? { contract_end_season: exit.contract_end_season } : {}) },
  };
}

async function fetchAll(supabase, table, select, apply) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase.from(table).select(select).order("id", { ascending: true }).range(from, from + 999);
    if (apply) q = apply(q);
    const { data, error } = await q;
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

function chunks(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// The game relaunched on 22/06; season changes logged before that belong to the old world.
export const RELAUNCH_AT = "2026-06-22T00:00:00Z";

/**
 * PURE. One release point per season change. The phase log (from 26/07) gives start
 * and finish; the older one-line log gives only the start. The phase log wins.
 */
export function parseTransitions(adminRows) {
  const byKey = new Map();
  for (const row of adminRows) {
    const m = row.meta ?? {};
    if (m.from_season_number == null || m.to_season_number == null) continue;
    const start = m.transition_at ?? row.created_at;
    if (ms(start) < ms(RELAUNCH_AT)) continue;
    const key = m.from_season_number;
    const t = byKey.get(key) ?? { from_season: m.from_season_number, to_season: m.to_season_number };
    if (m.source === "season_transition_phase") {
      if (m.status === "started") { t.started_at = start; t.phase = true; }
      if (m.status === "completed") t.finished_at = row.created_at;
    } else if (!t.phase) {
      t.started_at = start;
    }
    byKey.set(key, t);
  }
  return [...byKey.values()].filter((t) => t.started_at).sort((a, b) => ms(a.started_at) - ms(b.started_at))
    .map(({ phase, ...t }) => t);
}

/**
 * PURE. The arrival a won auction gives. seller_team_id on an auction is the team
 * that STARTED it, which can be a team bidding on a free rider it never owned
 * (routes/api.js: "seller_team_id as the initiator"). Only a seller who was paid
 * for that auction (a positive finance row) sold him.
 */
export function auctionArrival(a, paidSellers) {
  const sold = a.seller_team_id && a.seller_team_id !== a.current_bidder_id
    && paidSellers?.has(`${a.id}|${a.seller_team_id}`);
  return { rider_id: a.rider_id, team_id: a.current_bidder_id, at: a.actual_end, source: "auction", source_id: a.id,
    seller_team_id: sold ? a.seller_team_id : null };
}

export async function loadEvidence(supabase, { list5864Json = null } = {}) {
  const riders = await fetchAll(supabase, "riders",
    "id, firstname, lastname, team_id, pending_team_id, is_retired, acquired_at");
  const events = await fetchAll(supabase, "rider_ownership_events",
    "id, rider_id, from_team_id, to_team_id, related_entity_type, related_entity_id, occurred_at");
  const arrivals = events.filter((e) => e.to_team_id)
    .map((e) => ({ rider_id: e.rider_id, team_id: e.to_team_id, at: e.occurred_at, source: "event", source_id: e.id,
      seller_team_id: e.from_team_id ?? null }));

  const paidAuctions = new Set((await fetchAll(supabase, "finance_transactions",
    "id, related_entity_id, team_id, amount",
    (q) => q.eq("related_entity_type", "auction").lt("amount", 0)))
    .map((f) => `${f.related_entity_id}|${f.team_id}`));
  const paidSellers = new Set((await fetchAll(supabase, "finance_transactions",
    "id, related_entity_id, team_id, amount",
    (q) => q.eq("related_entity_type", "auction").gt("amount", 0)))
    .map((f) => `${f.related_entity_id}|${f.team_id}`));
  const auctions = await fetchAll(supabase, "auctions", "id, rider_id, seller_team_id, current_bidder_id, actual_end",
    (q) => q.eq("status", "completed").not("current_bidder_id", "is", null));
  for (const a of auctions) {
    if (!paidAuctions.has(`${a.id}|${a.current_bidder_id}`)) continue;
    arrivals.push(auctionArrival(a, paidSellers));
  }
  for (const o of await fetchAll(supabase, "transfer_offers", "id, rider_id, buyer_team_id, seller_team_id, updated_at", (q) => q.eq("status", "accepted"))) {
    arrivals.push({ rider_id: o.rider_id, team_id: o.buyer_team_id, at: o.updated_at, source: "transfer", source_id: o.id,
      seller_team_id: o.seller_team_id ?? null });
  }
  for (const s of await fetchAll(supabase, "swap_offers",
    "id, offered_rider_id, requested_rider_id, proposing_team_id, receiving_team_id, updated_at", (q) => q.eq("status", "accepted"))) {
    arrivals.push({ rider_id: s.offered_rider_id, team_id: s.receiving_team_id, at: s.updated_at, source: "swap", source_id: s.id,
      seller_team_id: s.proposing_team_id });
    arrivals.push({ rider_id: s.requested_rider_id, team_id: s.proposing_team_id, at: s.updated_at, source: "swap", source_id: s.id,
      seller_team_id: s.receiving_team_id });
  }
  for (const i of await fetchAll(supabase, "academy_intake", "id, rider_id, team_id, created_at, resolved_at", (q) => q.eq("status", "signed"))) {
    arrivals.push({ rider_id: i.rider_id, team_id: i.team_id, at: i.resolved_at ?? i.created_at, source: "academy", source_id: i.id });
  }

  const gaps = findGaps({ riders, arrivals, events });
  const gapIds = [...new Set(gaps.map((g) => g.rider.id))];

  const snapshot = new Map();
  const results = new Map();
  for (const part of chunks(gapIds, 40)) {
    const { data: snap, error } = await supabase.from("cutover_3645_backup_20260823")
      .select("row_id, team_id:row_before->>team_id, contract_end_season:row_before->>contract_end_season, is_retired:row_before->>is_retired, is_academy:row_before->>is_academy, retirement_notice_after_season:row_before->>retirement_notice_after_season")
      .eq("table_name", "riders").in("row_id", part);
    if (error) throw new Error(`snapshot: ${error.message}`);
    for (const s of snap ?? []) snapshot.set(s.row_id, { ...s, is_retired: s.is_retired === "true" });
    for (const r of await fetchAll(supabase, "race_results", "id, rider_id, team_id, imported_at",
      (q) => q.in("rider_id", part).lt("imported_at", EXIT_TRIGGER_AT))) {
      if (!results.has(r.rider_id)) results.set(r.rider_id, []);
      results.get(r.rider_id).push(r);
    }
  }
  const transitions = parseTransitions([
    ...await fetchAll(supabase, "admin_log", "id, created_at, meta", (q) => q.eq("action_type", "season_transition")),
    ...await fetchAll(supabase, "admin_log", "id, created_at, meta", (q) => q.eq("meta->>source", "season_transition_phase")),
  ]);
  const list5864 = new Map((list5864Json?.rows ?? []).map((r) => [r.riderId, r.teamId]));
  const graduation = new Map();
  for (const part of chunks(gapIds, 40)) {
    for (const g of await fetchAll(supabase, "academy_graduation", "id, rider_id, team_id, status, resolved_at",
      (q) => q.eq("status", "released").in("rider_id", part))) {
      if (!graduation.has(g.rider_id)) graduation.set(g.rider_id, []);
      graduation.get(g.rider_id).push(g);
    }
  }
  const aiTeams = new Set((await fetchAll(supabase, "teams", "id, is_ai", (q) => q.eq("is_ai", true))).map((t) => t.id));
  // rider_training_scores is large (about a million rows before 20/10): only the
  // riders with a gap, 40 at a time, pages of 1,000, up to the exit trigger day.
  const training = new Map();
  for (const part of chunks(gapIds, 40)) {
    for (const t of await fetchAll(supabase, "rider_training_scores", "id, rider_id, team_id, tick_date",
      (q) => q.in("rider_id", part).lte("tick_date", EXIT_TRIGGER_AT.slice(0, 10)))) {
      if (!training.has(t.rider_id)) training.set(t.rider_id, []);
      training.get(t.rider_id).push({ team_id: t.team_id, tick_date: t.tick_date });
    }
  }
  // contract_expired_release messages about the gap riders (related_id = rider).
  const messages = new Map();
  for (const part of chunks(gapIds, 40)) {
    for (const n of await fetchAll(supabase, "notifications", "id, user_id, related_id, created_at",
      (q) => q.eq("type", "contract_expired_release").in("related_id", part))) {
      if (!messages.has(n.related_id)) messages.set(n.related_id, []);
      messages.get(n.related_id).push({ id: n.id, user_id: n.user_id, created_at: n.created_at });
    }
  }
  const teamUsers = new Map((await fetchAll(supabase, "teams", "id, user_id")).map((t) => [t.id, t.user_id]));
  const frozenEvents = new Map();
  for (const a of await fetchAll(supabase, "admin_log", "id, action_type, created_at, meta",
    (q) => q.in("action_type", ["team_frozen", "team_unfrozen"]))) {
    const team = a.meta?.team_id;
    if (!team) continue;
    if (!frozenEvents.has(team)) frozenEvents.set(team, []);
    frozenEvents.get(team).push({ at: a.created_at, frozen: a.action_type === "team_frozen" });
  }
  return { gaps, snapshot, results, transitions, list5864, graduation, aiTeams, training, messages, teamUsers, frozenEvents };
}

export function classifyAll({ gaps, snapshot, results, transitions, list5864, graduation = new Map(), aiTeams = new Set(),
  training = new Map(), messages = new Map(), teamUsers = new Map(), frozenEvents = new Map() }) {
  return gaps.map(({ rider, arrival, kind }) => ({
    rider,
    exit: kind === "direct_trade"
      ? { rider_id: rider.id, from_team_id: arrival.team_id, arrival_at: arrival.at, level: "direct_trade",
          why: "sold_by_old_team", window: { from: arrival.at, to: arrival.next_at },
          evidence: [`arrival:${arrival.source}:${arrival.at}`, `next_arrival:${arrival.next_at}`] }
      : classifyExit({ rider, arrival, snapshot: snapshot.get(rider.id), transitions, list5864,
      results: results.get(rider.id), graduationReleases: graduation.get(rider.id),
      training: training.get(rider.id) ?? [],
      messages: messages.get(rider.id) ?? [], oldTeamUserId: teamUsers.get(arrival.team_id) ?? null,
      frozenEvents: frozenEvents.get(arrival.team_id) ?? [],
      oldTeamIsAi: aiTeams.has(arrival.team_id) }),
  }));
}

export function summarize(classified) {
  const out = {};
  for (const { exit } of classified) {
    const key = `${exit.level}:${exit.reason ?? exit.why}`;
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

const UNIQUE_VIOLATION = "23505";

/**
 * Writes the rows; a second run writes nothing. Returns how many rows were new.
 * The unique index on idempotency_key is PARTIAL (WHERE idempotency_key IS NOT NULL),
 * and PostgREST's on_conflict cannot carry that predicate (42P10). So: read which
 * keys exist, insert the rest, and if another writer got there first (23505), retry
 * that part one row at a time and skip the duplicates.
 */
export async function insertExitRows(supabase, rows) {
  let inserted = 0;
  // 40 keys keep the read URL well under PostgREST's ~16,000-character limit.
  for (const part of chunks(rows, 40)) {
    const { data: existing, error: readError } = await supabase.from("rider_ownership_events")
      .select("idempotency_key").in("idempotency_key", part.map((r) => r.idempotency_key));
    if (readError) throw new Error(`read: ${readError.message}`);
    const have = new Set((existing ?? []).map((r) => r.idempotency_key));
    const missing = part.filter((r) => !have.has(r.idempotency_key));
    if (!missing.length) continue;
    const { data, error } = await supabase.from("rider_ownership_events").insert(missing).select("id");
    if (!error) { inserted += (data ?? []).length; continue; }
    if (error.code !== UNIQUE_VIOLATION) throw new Error(`insert: ${error.message}`);
    for (const one of missing) {
      const single = await supabase.from("rider_ownership_events").insert([one]).select("id");
      if (single.error && single.error.code !== UNIQUE_VIOLATION) throw new Error(`insert: ${single.error.message}`);
      inserted += (single.data ?? []).length;
    }
  }
  return inserted;
}

// AGENTS rule 16: no clock reads inside the logic. The caller (the CLI) passes now.
function requireNow(now) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new Error("--apply needs now (a Date) from the caller");
  return now;
}

export async function run({ supabase, apply = false, archivePath = null, levels = DEFAULT_LEVELS,
  list5864Json = null, log = console.log, write = writeFile, now } = {}) {
  const evidence = await loadEvidence(supabase, { list5864Json });
  const classified = classifyAll(evidence);
  log(`gaps (left a team before 19/10 without an exit event): ${classified.length}`);
  log(`season changes found: ${evidence.transitions.map((t) => `${t.from_season}->${t.to_season}@${t.started_at}`).join(", ")}`);
  log(`#5864 list: ${evidence.list5864.size ? `${evidence.list5864.size} riders` : "not given (--evidence-5864)"}`);
  for (const [key, n] of Object.entries(summarize(classified)).sort()) log(`  ${key}: ${n}`);
  const chosen = classified.filter(({ exit }) => exit.occurred_at && levels.includes(exit.level));
  log(`rows for levels ${levels.join(",")}: ${chosen.length}`);
  for (const { exit } of chosen.slice(0, 5)) log(`  e.g. ${exit.rider_id.slice(0, 8)} ${exit.level} ${exit.reason} @ ${exit.occurred_at}`);

  if (!apply) {
    log("dry-run: nothing written. --apply --archive <file> needs the owner's go.");
    return { classified, chosen, inserted: 0 };
  }
  if (!archivePath) throw new Error("--apply needs --archive <file.json> (rule 38: plan first)");
  const rows = chosen.map(({ exit, rider }) => exitRow(exit, rider));
  // "wx": never overwrite an earlier archive.
  await write(archivePath, JSON.stringify({ issue: 9634, taken_at: requireNow(now).toISOString(), levels, rows,
    left_out: classified.filter(({ exit }) => !chosen.some((c) => c.exit === exit)).map(({ exit }) => exit) }, null, 2), { flag: "wx" });
  log(`archive written: ${archivePath}`);

  const inserted = await insertExitRows(supabase, rows);
  log(`inserted: ${inserted} (already there: ${rows.length - inserted})`);
  return { classified, chosen, inserted };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { createClient } = await import("@supabase/supabase-js");
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_KEY required (run via infisical).");
    process.exit(2);
  }
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
  const evidencePath = arg("--evidence-5864");
  const levels = arg("--levels") ? arg("--levels").split(",") : DEFAULT_LEVELS;
  await run({
    supabase: createClient(url, key, { auth: { persistSession: false } }),
    apply: process.argv.includes("--apply"),
    archivePath: arg("--archive"),
    levels,
    list5864Json: evidencePath ? JSON.parse(await readFile(evidencePath, "utf8")) : null,
    now: new Date(),
  });
}
