// backend/lib/raceStory.js
// #6350 #6234 #6469 #6512 (spor A for etapeside 2.0, #6570): løbshistorien som
// én ren afledning af etapens tidslinje (race_stage_timelines.events).
// Regler (SSOT): docs/RACE_ENGINE_RULES.md, afsnittet "Løbshistorien".
// Kontrakt (felter): docs/superpowers/specs/2026-10-14-race-story-contract.md
//
// Leverer tre ting til siden, alt udledt af loggen, intet opdigtet:
//   1. moments    - de afgørende øjeblikke: km (eller ærligt km-spænd), race-tid,
//                   tekst-nøgle + data.
//   2. checkpoints - mellemtider pr. top, spurt og mål: førerens tid, førergruppe
//                   og hullet for enhver gruppe (og dermed enhver rytter).
//   3. snapshots  - gruppernes positioner pr. tjekpunkt (til replay, inkl. de
//                   sidste 5 km via replayFrames).
//
// Kilden til tider er motorens egen kodning (engine/v4, official_times_v2+):
//   - `gap_update` udsendes pr. gruppe BAG fronten, kun når hullet har flyttet
//     sig siden sidste melding (segmentLoop.ts). En gruppe uden ny melding har
//     derfor stadig sit sidst meldte hul ("carried"). Under s5_profiles_v3 melder
//     et førende udbrud sig også på gab 0, med jagtafstand (#6814).
//   - `params.exact_time` er gruppens ankomsttid (s siden start) på
//     `params.exact_km` (exactPlace.ts). Førerens tid på et tjekpunkt er derfor
//     exact_time - gap_seconds for enhver melding på det km.
//   - Mellem to tjekpunkter bevæger hver linje sig med konstant tempo (samme
//     bevægelsesgrundlag som exactPlace.ts), så interpolation er motorens egen
//     model, ikke et gæt.
//
// #6234: en "indhentning" er kun en indhentning, når de indhentede ender i en
// gruppe med ryttere uden for dagens udbrud. En sammenkomst inden i udbruddet
// er en samling, og en kontakt mellem to grupper uden udbrydere er en
// sammenkomst af grupper, ikke "udbruddet hentet".
//
// #6469: ændrer et hul sig mere end en visningstærskel mellem to meldinger, uden
// at loggen har en hændelse i det vindue der rører gruppen eller fronten, får
// historien en afledt linje med km-vinduet og terrænet (toppe/spurter) i det.
//
// REN: ingen IO, input muteres aldrig, samme input giver samme output.
// Motoren og løbsudfaldet røres ikke: dette er kun hvad der vises.

import { deriveParticipationHistory, nonEscapeeAheadByRider, settleBreakawayOutcome } from "./raceParticipationHistory.ts";

export const RACE_STORY_VERSION = 1;

/** #6469: visningstærskel (sekunder) for et hul der skal forklares. */
export const GAP_CHANGE_EXPLAIN_SECONDS = 60;

/** Replay: frames over de sidste km (ejer-krav: inkl. de sidste 5 km). */
export const REPLAY_FINALE_KM = 5;

const REST_GROUP_ID = "peloton-0";

// Hændelser motoren stempler ved tjekpunktet (segmentets slut-km) på en v4-
// tidslinje uden exact_km (orders_gc_v2 og ældre v4-revisioner). Samme liste
// som frontendens stageTimelineKmSpan.ts.
const CHECKPOINT_STAMPED = new Set(["group_merged", "breakaway_caught", "peloton_splits", "breakaway_dropped"]);
const PASSAGES = new Set(["kom_passage", "intermediate_sprint"]);

// Bogføring i motoren, aldrig en linje i historien.
const BOOKKEEPING_ATTACK_KINDS = new Set(["stage_decided", "placement_gap", "gap_survived"]);
const SKIPPED_TYPES = new Set(["gap_update", "gc_context", "ttt_team_result", "day_word"]); // day_word (#7725): til referatet, ingen hændelse på vejen

// Hændelser der flytter grupper og derfor kan forklare et hul (#6469).
const STRUCTURE_TYPES = new Set([
  "breakaway_formed", "breakaway_caught", "breakaway_dropped", "breakaway_survived",
  "peloton_splits", "group_merged", "finale_attack", "favorite_crack", "incident",
]);

// Fog-gate (#1791): nøgler historien aldrig sender videre, selv hvis en ældre
// tidslinje skulle bære dem. Samme sæt som engine/v4/timeline.ts.
const FOG_KEYS = new Set([
  "cp", "wprime", "wprimemax", "dayform", "seconds_over_cp", "work_norm",
  "cohesion", "demand", "collectivecp", "deficit", "noise", "weight",
  "weights", "probability", "score", "energydeficit", "cpweights",
  "wprimeweights", "components", "finalscore", "terrain",
]);

function finite(value) {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function ids(value) {
  return Array.isArray(value) ? value.filter((id) => typeof id === "string" && id.length > 0) : [];
}

function str(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Rytterne en hændelse navngiver: `rider_ids` (liste) og/eller `rider_id`
 * (ental). Et rigtigt sent angreb (lateAttack.ts) skriver kun `rider_id`.
 */
function namedRiders(p) {
  const out = ids(p?.rider_ids);
  const single = str(p?.rider_id);
  if (single && !out.includes(single)) out.push(single);
  return out;
}

function cleanParams(params) {
  const out = {};
  for (const [key, value] of Object.entries(params ?? {})) {
    if (FOG_KEYS.has(key.toLowerCase())) continue;
    out[key] = value;
  }
  return out;
}

/** Engine-ordering km (det motoren skrev), aldrig flyttet. */
function recordedKm(event) {
  return finite(event?.km) ?? 0;
}

/** Hændelsens sande km: exact_km når motoren kender det, ellers dens egen km. */
function placeKm(event) {
  return finite(event?.params?.exact_km) ?? finite(event?.exact_km) ?? recordedKm(event);
}

// ── Loggens navnelister ───────────────────────────────────────────────────────
// Motoren regner et stykke vej ad gangen (frem til næste måling), og en linjes navneliste er fra stykkets
// begyndelse. Er en rytter styrtet eller kørt væk i et nyt udbrud imens, nævner en samling eller et split på samme
// stykke rytteren stadig i den gamle gruppe. Og en gruppe kan køre op til en anden, der selv lige er gået op i en tredje.

const LISTS_RIDERS = new Set(["breakaway_formed", "peloton_splits", "breakaway_dropped", "finale_attack", "group_merged"]);
const listsRiders = (event) => LISTS_RIDERS.has(event.type) && !BOOKKEEPING_ATTACK_KINDS.has(event.params?.kind);

/**
 * De samme hændelser i samme orden, med navnelister, der passer, når stykket er kørt. Input ændres ikke.
 * `left` siger for hver rettet hændelse, hvem der er taget af listen, og hvor de forlod gruppen. Skete hændelsen, før
 * de forlod den, var de med: se `ridersUntil`.
 */
function settledLists(ordered) {
  const measured = [...new Set(ordered.filter((e) => e.type === "gap_update").map(recordedKm))];
  const stretchEnd = (km) => measured.find((k) => k >= km - 1e-9) ?? km;
  // rytter -> { until, at, group, reformed }: har forladt sin gruppe på stykket ved `at`. group er den, rytteren kører i nu: det
  // nye udbrud, null lige efter et styrt, og derefter den gruppe, loggen flytter rytteren til herfra.
  const moved = new Map();
  const joined = new Map(); // gruppe -> den, den er gået op i
  const left = new Map(); // rettet hændelse -> { event, at: rytter -> km }
  const seen = new Set(); // grupper, loggen har nævnt
  const groupNow = (id) => {
    const seen = new Set();
    while (joined.has(id) && !seen.has(id)) { seen.add(id); id = joined.get(id); }
    return id;
  };
  /** Den enlige gruppe efter et uheld: den bærer uheldets navn, eller den nævnes for første gang, når den bliver samlet med en anden. */
  const isIncidentSolo = (event, groupId) => INCIDENT_SOLO_ID.test(groupId ?? "")
    || (event.type === "group_merged" && UNNAMED_SOLO_ID.test(groupId ?? "") && !seen.has(groupId));
  const belongs = (rider, km, event, named) => {
    const own = moved.get(rider);
    if (!own || own.until < km - 1e-9) return true;
    const groupId = str(event.params.group_id);
    if (!own.group) return named.length === 1 && isIncidentSolo(event, groupId);
    // Et angreb i en ny gruppe er rytterens eget, også når loggen ikke siger, hvor det kom fra. Efter et nyt udbrud gælder
    // det ikke: angrebet kan være sket før udbruddet, selv om det står efter det i loggen.
    if (event.type === "finale_attack" && !own.reformed && !seen.has(groupId)) return true;
    // Et split fra den gruppe, rytteren kører i nu, tager rytteren med.
    const from = event.type === "group_merged" ? null : str(event.params.source_group_id) ?? str(event.params.from_group_id);
    const now = groupNow(own.group);
    return [own.group, now].includes(groupId) || (from != null && [own.group, now].includes(from));
  };
  const events = ordered.map((event) => {
    const p = event.params ?? {}, km = recordedKm(event), groupId = str(p.group_id);
    let settled = event;
    if (event.type === "incident" && p.outcome === "time_loss" && str(p.rider_id)) moved.set(p.rider_id, { until: stretchEnd(km), at: placeKm(event), group: null });
    if (listsRiders(event)) {
      const named = event.type === "finale_attack" ? namedRiders(p) : ids(p.rider_ids);
      const gone = named.filter((id) => !belongs(id, km, event, named));
      if (gone.length) {
        settled = withoutRiders(event, new Set(gone));
        left.set(settled, { event, at: new Map(gone.map((id) => [id, moved.get(id).at])) });
      }
    }
    if (event.type === "group_merged") {
      const into = str(p.into_group_id), target = into && groupNow(into);
      if (target && target !== into && target !== groupId) {
        const before = left.get(settled);
        const onward = (e) => ({ ...e, params: { ...e.params, into_group_id: target } });
        settled = onward(settled);
        if (before) left.set(settled, { ...before, event: onward(before.event) });
      }
      if (groupId && target && target !== groupId) joined.set(groupId, target);
    } else if (groupId && (listsRiders(event) || event.type === "gap_update")) joined.delete(groupId); // gruppen kører igen
    if (listsRiders(event)) {
      const now = event.type === "group_merged" ? str(settled.params.into_group_id) : groupId;
      for (const id of namedRiders(settled.params)) if (moved.has(id)) moved.set(id, { ...moved.get(id), group: now });
    }
    // En indhentning står lige før sin egen samling og er ikke en tidligere omtale.
    if (event.type !== "breakaway_caught") for (const id of [groupId, str(p.into_group_id), str(p.source_group_id)]) if (id) seen.add(id);
    if (event.type === "breakaway_formed" && p.reformation === true) {
      for (const id of ids(settled.params.rider_ids)) moved.set(id, { until: stretchEnd(km), at: placeKm(event), group: groupId, reformed: true });
    }
    return settled;
  });
  return { events, left };
}

/** Hændelsen uden de ryttere, der har forladt gruppen. */
function withoutRiders(event, gone) {
  const params = { ...event.params };
  if (Array.isArray(params.rider_ids)) params.rider_ids = params.rider_ids.filter((id) => !gone.has(id));
  if (gone.has(params.rider_id)) delete params.rider_id;
  return { ...event, params };
}

/** Hændelsen med de ryttere, der var i gruppen på `km` (fra settledLists): dem, der først forlod den senere, er med. */
function ridersUntil(settled, left, km) {
  const change = left.get(settled);
  if (!change) return settled;
  const gone = [...change.at].filter(([, at]) => at <= km + 1e-9).map(([id]) => id);
  return gone.length ? withoutRiders(change.event, new Set(gone)) : change.event;
}

/**
 * Samles flere grupper på samme sted, er det en kæde: en gruppe går først op i en anden, når alle, der skal op til den,
 * er nået frem. Ellers følger de sidste ikke med. `transitions` er sorteret efter sted (order 2 = går op i en anden).
 */
export function orderMergeChains(transitions) {
  const out = [];
  const waiting = [...transitions];
  while (waiting.length) {
    let i = 0;
    const seen = new Set([waiting[0]]);
    // Gå baglæns i kæden til den bageste gruppe, der stadig mangler. En ring stopper ved den første, vi har set.
    for (;;) {
      const next = waiting.findIndex((y) => waiting[i].order === 2 && y.order === 2 && !seen.has(y)
        && Math.abs(y.km - waiting[i].km) < 1e-9 && y.span.into_group_id === waiting[i].span.group_id);
      if (next < 0) break;
      i = next;
      seen.add(waiting[i]);
    }
    out.push(...waiting.splice(i, 1));
  }
  return out;
}

// ── Gruppe-medlemskab (replay af loggen) ──────────────────────────────────────
// Feltet starter samlet i "peloton-0". Ryttere der ikke er nævnt i en anden
// gruppe, kører i "resten" (rest-gruppen følger peloton-0's id gennem merges),
// så historien virker uden startliste. Et uheldsoffer kører i sin egen solo-
// gruppe (`solo-m10-<segment>-<seq>`), som incident-eventet ikke navngiver.
// Rytteren udledes af id'et med motorens egen navngivning (incidents.ts,
// makeIncidentSoloGroupId), ikke af rækkefølgen grupperne nævnes i
// (`members_inferred: true`):
//   - M10 behandler et segments kandidater i rider_id-orden (localeCompare),
//     og hvert uheld der tager rytteren ud af gruppen (tidstab ELLER
//     udgåelse, ikke 3 km-reglen) får næste <seq>. Et uheld fra en anden
//     mekanik (`cause`, fx nedkørslen) får ikke et solo-m10-id.
//   - Segmentets uheld er de endnu ikke tildelte M10-uheld på eller før det
//     km hvor gruppen først nævnes (motoren melder en ny gruppe ved
//     segmentets slut), afgrænset af de segmenter der allerede er tildelt.
// Kan id'et ikke føres tilbage til en ventende rytter, forbliver han ventende
// (hullet er ukendt), hellere end at få en anden rytters gruppe.

const INCIDENT_SOLO_ID = /^solo-m10-(\d+)-(\d+)$/;
const UNNAMED_SOLO_ID = /^solo-\d+$/;

function createMembership(fieldCount, soloLists = new Map()) {
  return {
    fieldCount,
    soloLists, // enlig gruppe uden navn -> rytterne på loggens senere liste
    groups: new Map(), // id -> Set(rider)
    restId: REST_GROUP_ID,
    placed: new Map(), // rider -> group id (eksplicit placeret)
    abandoned: new Set(),
    pendingSolo: [], // uheldsofre uden kendt gruppe endnu
    inferred: new Set(), // gruppe-id'er hvis medlemmer er udledt
    measuredKms: [], // hvor loggen har målt grupperne indtil nu
    m10Incidents: [], // { rider, km, assigned } - M10-uheld der tog rytteren ud af gruppen
    m10Segments: new Map(), // segment -> { riders (seq-orden), minKm, maxKm }
    m10Seen: new Set(), // solo-m10-id'er der allerede er ført tilbage
  };
}

function removeRider(m, id) {
  const current = m.placed.get(id);
  if (current) m.groups.get(current)?.delete(id);
  m.placed.delete(id);
}

function placeRiders(m, groupId, riderIds) {
  if (!groupId) return;
  if (!m.groups.has(groupId)) m.groups.set(groupId, new Set());
  for (const id of riderIds) {
    // En udgået rytter kører aldrig igen, heller ikke hvis en senere hændelse
    // (fx en sammenlægning) stadig nævner ham.
    if (m.abandoned.has(id)) continue;
    removeRider(m, id);
    m.pendingSolo = m.pendingSolo.filter((p) => p !== id);
    m.groups.get(groupId).add(id);
    m.placed.set(id, groupId);
  }
}

function ensureGroup(m, groupId) {
  if (!groupId || m.groups.has(groupId) || groupId === m.restId) return;
  m.groups.set(groupId, new Set());
}

/** Segmentets M10-uheld i motorens seq-orden (se blokken øverst). */
function incidentSegmentRiders(m, segment, km) {
  const known = m.m10Segments.get(segment);
  if (known) return known.riders;
  let lo = -Infinity;
  let hi = Infinity;
  for (const [s, info] of m.m10Segments) {
    if (info.minKm == null) continue;
    if (s < segment) lo = Math.max(lo, info.maxKm);
    else if (s > segment) hi = Math.min(hi, info.minKm);
  }
  const possible = m.m10Incidents.filter((x) => !x.assigned && x.km <= km + 1e-9 && x.km >= lo - 1e-9 && x.km <= hi + 1e-9);
  // Loggen nævner normalt gruppen ved næste måling. Et ældre uheld, som aldrig fik en gruppe, tæller kun med, når der ikke er et nyere.
  const since = Math.max(-Infinity, ...m.measuredKms.filter((k) => k < km - 1e-9));
  const recent = possible.filter((x) => x.km >= since - 1e-9);
  const inSegment = recent.length ? recent : possible;
  for (const x of inSegment) x.assigned = true;
  const riders = inSegment.map((x) => x.rider).sort((a, b) => a.localeCompare(b));
  const kms = inSegment.map((x) => x.km);
  m.m10Segments.set(segment, { riders, minKm: kms.length ? Math.min(...kms) : null, maxKm: kms.length ? Math.max(...kms) : null });
  return riders;
}

/** Første gang loggen nævner en uheldsgruppe: knyt dens rytter til den. */
function resolveIncidentGroup(m, groupId, km) {
  const match = INCIDENT_SOLO_ID.exec(groupId ?? "");
  if (!match || m.m10Seen.has(groupId)) return;
  m.m10Seen.add(groupId);
  const rider = incidentSegmentRiders(m, Number(match[1]), km)[Number(match[2])];
  if (!rider || !m.pendingSolo.includes(rider)) return;
  placeRiders(m, groupId, [rider]);
  m.inferred.add(groupId);
}

/**
 * #7388: navngiver en sammenlægning ud af resten kun en del af dens ryttere?
 * Ved målet splitter motoren hovedgruppen med én group_merged pr. tidsgruppe
 * (4/11/3/134); kun den sidste tømmer resten. Resten bliver i kildegruppen så
 * længe der er ryttere tilbage (eksplicitte eller unavngivne), så gruppernes
 * størrelser summerer til feltet. Uden field_count: kun eksplicitte medlemmer.
 */
function isPartialRestMerge(m, fromId, namedIds) {
  if (!fromId || fromId !== m.restId || !namedIds.length) return false;
  const named = new Set(namedIds);
  const left = [...(m.groups.get(fromId) ?? [])].filter((id) => !named.has(id)).length;
  if (left > 0) return true;
  if (m.fieldCount == null) return false;
  // Unavngivne i resten der nu navngives (ikke placeret, ikke udgået, ikke ventende uheldsoffer).
  const leaving = new Set(namedIds.filter((id) => !m.abandoned.has(id) && !m.placed.has(id) && !m.pendingSolo.includes(id)));
  const { size } = groupView(m, fromId);
  return (size ?? 0) - (m.groups.get(fromId)?.size ?? 0) - leaving.size > 0;
}

function mergeGroups(m, fromId, intoId, namedIds) {
  if (!fromId || !intoId || fromId === intoId) return;
  ensureGroup(m, intoId);
  if (isPartialRestMerge(m, fromId, namedIds)) {
    // Kun de navngivne skifter gruppe; resten (og kildegruppen) består.
    placeRiders(m, intoId, namedIds);
    return;
  }
  const moving = new Set([...(m.groups.get(fromId) ?? []), ...namedIds]);
  if (fromId === m.restId) {
    // Resten (de unavngivne) følger med ind i den nye gruppe.
    m.restId = intoId;
  }
  m.groups.delete(fromId);
  placeRiders(m, intoId, [...moving]);
  if (m.inferred.has(fromId)) m.inferred.add(intoId);
}

/** Uafhængig kopi af medlemskabet (tilstanden på en passage, uden at røre replayet). */
function cloneMembership(m) {
  return {
    ...m,
    groups: new Map([...m.groups].map(([id, members]) => [id, new Set(members)])),
    placed: new Map(m.placed),
    abandoned: new Set(m.abandoned),
    pendingSolo: [...m.pendingSolo],
    inferred: new Set(m.inferred),
    measuredKms: [...m.measuredKms],
    m10Incidents: m.m10Incidents.map((x) => ({ ...x })),
    m10Segments: new Map(m.m10Segments),
    m10Seen: new Set(m.m10Seen),
  };
}

/** #6350: et uheldsoffers solo-gruppe opstod ved uheldet, ikke ved første melding. */
function startAtIncident(span, ordered, inferred) {
  if (!INCIDENT_SOLO_ID.test(span.group_id) && !(UNNAMED_SOLO_ID.test(span.group_id) && inferred.has(span.group_id))) return;
  const crash = ordered.findLast((e) => e.type === "incident" && namedRiders(e.params).includes(span.rider_ids[0]) && placeKm(e) <= span.from_km);
  if (crash) span.from_km = round2(placeKm(crash));
}

/**
 * Gruppen en hændelse danner på vejen og gruppen den kom fra (samme regler
 * som medlemskabet), eller null.
 */
function spanOpening(event, restId) {
  const p = event.params ?? {};
  const groupId = str(p.group_id);
  if (!groupId) return null;
  switch (event.type) {
    case "breakaway_formed":
      return ids(p.rider_ids).length ? { groupId, source: restId } : null;
    case "peloton_splits":
    case "breakaway_dropped":
      return ids(p.rider_ids).length ? { groupId, source: str(p.source_group_id) ?? str(p.from_group_id) } : null;
    case "finale_attack":
      return namedRiders(p).length && !BOOKKEEPING_ATTACK_KINDS.has(p.kind) ? { groupId, source: str(p.source_group_id) } : null;
    default:
      return null;
  }
}

function abandonRider(m, id) {
  removeRider(m, id);
  // Et uheldsoffer der senere udgår, venter ikke længere på sin solo-gruppe
  // (ellers tælles han dobbelt uden for resten og kan knyttes til en gruppe).
  m.pendingSolo = m.pendingSolo.filter((p) => p !== id);
  m.abandoned.add(id);
}

/**
 * Et uheld fra en anden mekanik (fx nedkørslen) giver en enlig gruppe, som loggen først siger, hvem er i, når gruppen
 * er hentet eller samlet med en anden. Den, loggen nævner dér, og som venter på sin gruppe nu, er rytteren. Er der kun
 * én tilbage, som loggen ikke har sat navn på, er det den. Ellers gættes der ikke.
 */
function nameUnnamedSolo(m, groupId) {
  if (!UNNAMED_SOLO_ID.test(groupId ?? "") || m.groups.get(groupId)?.size) return;
  const waiting = m.pendingSolo.filter((id) => !m.m10Incidents.some((x) => x.rider === id && !x.assigned));
  const listed = waiting.filter((id) => m.soloLists.get(groupId)?.has(id));
  const elsewhere = new Set([...m.soloLists].filter(([id]) => id !== groupId && !m.groups.get(id)?.size).flatMap(([, riders]) => [...riders]));
  const known = listed.length ? listed : waiting.filter((id) => !elsewhere.has(id));
  if (known.length !== 1) return;
  placeRiders(m, groupId, known);
  m.inferred.add(groupId);
}

/** Enlige grupper uden navn -> rytterne på listen, når loggen siger, at gruppen er hentet eller samlet med en anden. */
function listsOfUnnamedSolos(events) {
  const out = new Map();
  for (const event of events) {
    const id = str(event.params?.group_id);
    if ((event.type === "group_merged" || event.type === "breakaway_caught") && UNNAMED_SOLO_ID.test(id ?? "") && !out.has(id)) out.set(id, new Set(ids(event.params.rider_ids)));
  }
  return out;
}

function applyMembership(m, event) {
  const p = event.params ?? {};
  const named = ids(p.rider_ids);
  const groupId = str(p.group_id);
  for (const id of [p.group_id, p.into_group_id, p.source_group_id, p.from_group_id, p.chase_group_id]) {
    if (str(id)) resolveIncidentGroup(m, id, recordedKm(event));
  }
  switch (event.type) {
    case "breakaway_formed":
    case "peloton_splits":
    case "breakaway_dropped":
      if (groupId && named.length) placeRiders(m, groupId, named);
      break;
    case "finale_attack": {
      // lateAttack.ts navngiver angriberen i `rider_id` (ental).
      const attackers = namedRiders(p);
      if (groupId && attackers.length && !BOOKKEEPING_ATTACK_KINDS.has(p.kind)) placeRiders(m, groupId, attackers);
      break;
    }
    case "group_merged":
      mergeGroups(m, groupId, str(p.into_group_id), named);
      break;
    case "incident": {
      const rider = str(p.rider_id);
      if (!rider || m.abandoned.has(rider)) break;
      // M10's egne uheld (uden `cause`) tager et solo-m10-seq, også en udgåelse.
      if (p.cause == null && (p.outcome === "abandoned" || p.outcome === "time_loss")) {
        m.m10Incidents.push({ rider, km: recordedKm(event), assigned: false });
      }
      if (p.outcome === "abandoned") abandonRider(m, rider);
      else if (p.outcome === "time_loss") { removeRider(m, rider); m.pendingSolo.push(rider); }
      break;
    }
    case "outside_time_limit":
      for (const id of named) abandonRider(m, id);
      break;
    default:
      break;
  }
  if (event.type === "gap_update") {
    if (m.measuredKms.at(-1) !== recordedKm(event)) m.measuredKms.push(recordedKm(event));
    nameUnnamedSolo(m, groupId);
    ensureGroup(m, groupId);
  }
}

function groupView(m, groupId) {
  const explicit = [...(m.groups.get(groupId) ?? [])].sort();
  if (groupId !== m.restId) {
    return { rider_ids: explicit, size: explicit.length, includes_rest: false, members_inferred: m.inferred.has(groupId) };
  }
  // Resten: eksplicitte medlemmer + alle ikke-placerede, ikke-udgåede ryttere.
  const outside = m.placed.size - explicit.length + m.abandoned.size + m.pendingSolo.length;
  const size = m.fieldCount != null ? Math.max(explicit.length, m.fieldCount - outside) : null;
  return { rider_ids: explicit, size, includes_rest: true, members_inferred: false };
}

function liveGroupIds(m) {
  const out = new Set([m.restId]);
  for (const [id, members] of m.groups) if (members.size > 0) out.add(id);
  for (const id of m.groups.keys()) if (id.startsWith("solo-m10-")) out.add(id);
  return [...out];
}

// ── Førerens tidslinje ─────────────────────────────────────────────────────────

function buildLeaderLine(events, finishKm) {
  const points = new Map([[0, 0]]);
  for (const event of events) {
    const p = event.params ?? {};
    if (event.type === "gap_update") {
      const t = finite(p.exact_time);
      const gap = finite(p.gap_seconds);
      if (t != null && gap != null) {
        const km = placeKm(event);
        const leader = round2(t - gap);
        if (!points.has(km)) points.set(km, leader);
      }
    } else if (event.type === "finish") {
      const t = finite(p.exact_time);
      if (t != null) points.set(finishKm ?? placeKm(event), round2(t));
    }
  }
  return [...points.entries()].map(([km, time]) => ({ km, time })).sort((a, b) => a.km - b.km);
}

/** Førerens tid ved et km (lineært mellem kendte punkter; null udenfor). */
export function leaderTimeAt(story, km) {
  const line = story?.leader_line ?? [];
  if (!line.length || km == null) return null;
  for (let i = 0; i < line.length; i++) {
    const point = line[i];
    if (Math.abs(point.km - km) < 1e-6) return point.time;
    if (point.km > km) {
      if (i === 0) return null;
      const prev = line[i - 1];
      return round2(prev.time + ((point.time - prev.time) * (km - prev.km)) / (point.km - prev.km));
    }
  }
  return null;
}

// ── Hovedfunktion ──────────────────────────────────────────────────────────────

/** #7734: linjen en sen halvdel kører på, før den når gruppen på tjekpunktet. */
function ownLineId(groupId) {
  return `${groupId}-late`;
}

/** Motorens egen rækkefølge: km som skrevet, samme km = input-rækkefølgen. */
function engineOrder(events) {
  return (Array.isArray(events) ? events : [])
    .map((event, i) => ({ event, i }))
    .filter(({ event }) => event && typeof event.type === "string")
    .sort((a, b) => recordedKm(a.event) - recordedKm(b.event) || a.i - b.i)
    .map(({ event }) => event);
}

/**
 * #6350: rytternes gruppe lige før `km`, med historiens eget medlemskabs-replay.
 * Svaret er et opslag rytter -> gruppe-id, null når han hverken kører i en gruppe
 * (udgået) eller har en kendt gruppe (uheldsoffer der venter på sin solo-gruppe).
 */
export function riderGroupsBefore(events, km) {
  const ordered = engineOrder(events);
  const m = createMembership(finite(ordered.find((e) => e.type === "stage_start")?.params?.field_count));
  for (const event of ordered) if (placeKm(event) < km) applyMembership(m, event);
  return (id) => (m.abandoned.has(id) || m.pendingSolo.includes(id) ? null : m.placed.get(id) ?? m.restId);
}

/**
 * @param {{
 *   events: Array<{km?: number, type: string, params?: object}>,
 *   timelineVersion?: number|null,
 *   results?: Array<{rider_id: string, rank: number, gap_s?: number}>|null,
 *   startlist?: string[]|null,
 * }} input
 */
export function buildRaceStory({ events = [], timelineVersion = null, results = null, startlist = null } = {}) {
  const logged = engineOrder(events);
  const { events: ordered, left } = settledLists(logged);

  const start = ordered.find((e) => e.type === "stage_start");
  const finish = ordered.find((e) => e.type === "finish");
  const distanceKm = finite(start?.params?.distance_km) ?? (finish ? recordedKm(finish) : null);
  const fieldCount = finite(start?.params?.field_count) ?? (Array.isArray(startlist) ? startlist.length : null);
  const finishKm = finish ? recordedKm(finish) : distanceKm;
  const precise = ordered.some((e) => finite(e.params?.exact_time) != null);
  // En enkeltstart/holdtidskørsel har ingen grupper at fortælle om: mellem-
  // og sluttider står i resultatet (siden bruger race_results), ikke i loggen.
  const timeTrial = /^(itt|ttt)/.test(String(start?.params?.profile_type ?? ""));

  // Udbruddets historie læses af loggen, som mærkerne og trætheden gør det, så de tre altid siger det samme.
  const history = deriveParticipationHistory(logged, Array.isArray(startlist) ? startlist : []);
  const morning = history.morningRiderIds;

  const story = {
    version: RACE_STORY_VERSION,
    timeline_version: timelineVersion ?? null,
    distance_km: distanceKm,
    field_count: fieldCount,
    precise_times: precise,
    time_trial: timeTrial,
    leader_line: timeTrial ? [] : buildLeaderLine(ordered, finishKm),
    moments: [],
    snapshots: [],
    checkpoints: [],
    group_spans: [],
    breakaway: null,
  };

  // Ærlige km-spænd for tjekpunkt-stemplede hændelser uden exact_km (#6350).
  const checkpointEngine = typeof timelineVersion === "number" && timelineVersion >= 2;
  const anchors = [...new Set([0, ...ordered
    .filter((e) => e.type === "gap_update" || PASSAGES.has(e.type) || CHECKPOINT_STAMPED.has(e.type))
    .map(recordedKm)])].sort((a, b) => a - b);
  const spanOf = (event) => {
    if (finite(event.params?.exact_km) != null || !checkpointEngine || !CHECKPOINT_STAMPED.has(event.type)) return null;
    const km = recordedKm(event);
    if (finishKm != null && km >= finishKm) return null;
    let from = 0;
    for (const a of anchors) { if (a < km) from = a; else break; }
    return from < km ? { from, to: km } : null;
  };

  const m = createMembership(fieldCount, listsOfUnnamedSolos(ordered));
  const lastGap = new Map(); // group id -> { km, gap }
  const observations = []; // { km, group_id, gap } (alle gruppe-målinger)
  const snapshotsByKm = new Map();

  // record=false: tilstanden ved en passage uden gap_update på samme km (til
  // kontrolpunktet), ikke et snapshot i replay-rækken. `membership` er
  // medlemskabet på stedet; `fresh` er hullet for en gruppe der er dannet
  // siden sidste melding (passagen ligger inde i et segment).
  const takeSnapshot = (km, { record = true, membership = m, fresh = null } = {}) => {
    const leaderTime = leaderTimeAt(story, km);
    const reportedHere = new Map(observations.filter((o) => Math.abs(o.km - km) < 1e-6).map((o) => [o.group_id, o.gap]));
    const groups = [];
    for (const id of liveGroupIds(membership)) {
      const view = groupView(membership, id);
      if (view.size === 0 && !reportedHere.has(id)) continue;
      let gap; let source;
      if (reportedHere.has(id)) { gap = reportedHere.get(id); source = "reported"; }
      else if (lastGap.has(id)) { gap = lastGap.get(id).gap; source = "carried"; }
      else if (fresh?.has(id)) { gap = fresh.get(id); source = "carried"; }
      else { gap = 0; source = "front"; }
      groups.push({ group_id: id, ...view, gap: Math.max(0, gap), source });
    }
    // Fronten meldes aldrig (hul 0). Er ingen gruppe på 0, er en ikke-meldt
    // gruppe kommet forrest igen: den med mindst båret hul. Motoren har da
    // flyttet nulpunktet med netop det hul, så de andre bårne huller flyttes
    // med (en meldt gruppe står allerede mod den nye front).
    if (groups.length && !groups.some((g) => g.gap === 0)) {
      const carried = groups.filter((g) => g.source === "carried");
      if (carried.length) {
        const shift = Math.min(...carried.map((g) => g.gap));
        for (const g of carried) {
          g.gap = Math.max(0, g.gap - shift);
          if (g.gap === 0) g.source = "front";
        }
      }
    }
    for (const g of groups) {
      g.gap_s = round2(g.gap);
      g.time_s = leaderTime == null ? null : round2(leaderTime + g.gap);
      g.gap_source = g.source;
      delete g.gap;
      delete g.source;
    }
    groups.sort((a, b) => a.gap_s - b.gap_s || (b.size ?? 0) - (a.size ?? 0) || a.group_id.localeCompare(b.group_id));
    // Udgåede ryttere (uheld eller uden for tidsgrænsen) indtil dette km: de
    // har hverken mellemtid eller måltid herfra.
    // Uheldsofre der endnu ikke er knyttet til deres solo-gruppe: de er ikke i
    // resten, og deres hul kendes først når loggen navngiver gruppen.
    const snapshot = { km: round2(km), leader_time_s: leaderTime, groups, out_rider_ids: [...membership.abandoned].sort(), pending_rider_ids: [...membership.pendingSolo].sort() };
    if (record) snapshotsByKm.set(round2(km), snapshot);
    return snapshot;
  };

  // Gruppernes levetid på vejen (replay): fra split/dannelse til sammenlægning,
  // på hændelsens sande km. `rider_ids` er gruppens eksplicitte medlemmer lige
  // efter hændelsen der dannede den (så replay kan vise en gruppe der både
  // opstår og forsvinder mellem to snapshots).
  const openSpans = new Map([[REST_GROUP_ID, { group_id: REST_GROUP_ID, from_km: 0, to_km: null, source_group_id: null, into_group_id: null, rider_ids: [] }]]);
  const spans = [];
  const lateJoins = new Map(); // group id -> [{ km, rider_ids }]
  const openSpan = (groupId, fromKm, sourceId) => {
    if (!groupId || openSpans.has(groupId)) return null;
    const span = { group_id: groupId, from_km: round2(fromKm), to_km: null, source_group_id: sourceId ?? null, into_group_id: null, rider_ids: [] };
    openSpans.set(groupId, span);
    return span;
  };
  /** Returnerer de spans hændelsen åbnede (medlemmerne sættes efter medlemskabet). */
  const trackSpans = (event) => {
    const p = event.params ?? {};
    const groupId = str(p.group_id);
    // #7734: en sen halvdel med egen linje kører fra kildegruppen og når først gruppen
    // på tjekpunktet. Linjen findes kun her: medlemskabet skifter gruppe på tjekpunktet.
    if (event.type === "peloton_splits" && p.own_line && groupId) {
      spans.push({
        group_id: ownLineId(groupId),
        from_km: round2(placeKm(event)),
        to_km: round2(recordedKm(event)),
        source_group_id: str(p.source_group_id),
        into_group_id: groupId,
        rider_ids: ids(p.rider_ids).filter((id) => !m.abandoned.has(id)),
      });
      return [];
    }
    // #6350: en sen halvdel af et split danner ikke gruppen, den slutter sig til.
    if (event.type === "peloton_splits" && p.joined_late && groupId && openSpans.has(groupId)) {
      lateJoins.set(groupId, [...(lateJoins.get(groupId) ?? []), { km: round2(placeKm(event)), rider_ids: ids(p.rider_ids) }]);
      return [];
    }
    const opening = spanOpening(event, m.restId);
    if (opening) return [openSpan(opening.groupId, placeKm(event), opening.source)].filter(Boolean);
    if (event.type === "gap_update") return [openSpan(groupId, placeKm(event), null)].filter(Boolean);
    if (event.type === "group_merged") {
      const into = str(p.into_group_id);
      const span = openSpans.get(groupId);
      if (!span || !into || into === groupId) return [];
      // #7388: en delvis sammenlægning ud af resten er en ny gruppe der danner sig
      // af de navngivne; kildegruppen (resten) lever videre.
      if (isPartialRestMerge(m, groupId, ids(p.rider_ids))) return [openSpan(into, placeKm(event), groupId)].filter(Boolean);
      const opened = openSpan(into, placeKm(event), null);
      // Motoren kan placere et split og en sammenlægning i samme segment med
      // kontaktpunktet før separationspunktet (to skøn fra samme endepunkter).
      // Levetiden er da nul på split-punktet, aldrig negativ.
      span.to_km = round2(Math.max(span.from_km, placeKm(event)));
      span.into_group_id = into;
      openSpans.delete(groupId);
      spans.push(span);
      return [opened].filter(Boolean);
    }
    return [];
  };
  /** Kilden til en gruppe der er åben ved km (seneste span der startede senest der). */
  const spanSourceAt = (groupId, km) => {
    let best = null;
    for (const s of [...spans, ...openSpans.values()]) {
      if (s.group_id === groupId && s.from_km <= km + 1e-9 && (!best || s.from_km >= best.from_km)) best = s;
    }
    return best?.source_group_id ?? null;
  };
  const passageStates = new Map(); // km -> tilstand ved en passage uden snapshot

  // Tilstanden PÅ en passage inde i et segment. Motoren stempler strukturelle
  // hændelser ved segmentets slut (`km`), men de skete på `exact_km`: et split
  // med exact_km før passagen er sket når feltet passerer toppen, også selv om
  // dets km er segmentets slut. Medlemskabet er derfor loggen til og med
  // passagen PLUS de senere stemplede hændelser hvis sande km ligger
  // før passagen (i motorens rækkefølge, på en kopi). En gruppe dannet siden
  // sidste melding får sit eget målte hul (hændelsens exact_time på dens
  // exact_km), ellers hullet fra gruppen den kom fra; aldrig "forrest" af mangel
  // på en melding.
  const passageState = (km) => {
    const early = ordered.filter((e) => recordedKm(e) > km + 1e-9 && placeKm(e) < km - 1e-9);
    const membership = early.length ? cloneMembership(m) : m;
    const sources = new Map();
    const lineGain = new Map(); // #7734: egen linje -> hvad den har tabt til kildegruppen på passagen
    for (const settled of early) {
      const e = ridersUntil(settled, left, km);
      // #7734: på vejen kører den sene halvdel på sin egen linje, ikke i gruppen endnu.
      const onRoad = e.params?.own_line ? { ...e, params: { ...e.params, group_id: ownLineId(str(e.params.group_id)) } } : e;
      const opening = spanOpening(onRoad, membership.restId);
      if (opening && !sources.has(opening.groupId)) sources.set(opening.groupId, opening.source);
      applyMembership(membership, onRoad);
      if (onRoad !== e) lineGain.set(onRoad.params.group_id, (finite(e.params.gap_seconds) ?? 0) * (km - placeKm(e)) / (recordedKm(e) - placeKm(e)));
    }
    const measured = new Map(); // group -> { km, gap }
    for (const e of ordered) {
      const pk = placeKm(e);
      const ep = e.params ?? {};
      const gid = str(ep.group_id);
      const t = finite(ep.exact_time);
      if (pk > km + 1e-9 || !gid || t == null) continue;
      // En sammenlægning/indhentning måler gruppen der forsvinder, et uheld
      // rytterens egen tid (inkl. stoppet), og bogføringen er ingen måling.
      if (e.type === "incident" || e.type === "breakaway_caught" || e.type === "group_merged") continue;
      if (e.type === "finale_attack" && BOOKKEEPING_ATTACK_KINDS.has(ep.kind)) continue;
      const leader = leaderTimeAt(story, pk);
      if (leader == null) continue;
      const prev = measured.get(gid);
      if (!prev || pk >= prev.km) measured.set(gid, { km: pk, gap: round2(Math.max(0, t - leader)) });
    }
    const resolve = (id, depth) => {
      if (!id || depth > 8) return null;
      if (lastGap.has(id)) return lastGap.get(id).gap;
      if (measured.has(id)) return measured.get(id).gap;
      return resolve(sources.get(id) ?? spanSourceAt(id, km), depth + 1);
    };
    const fresh = new Map();
    for (const id of liveGroupIds(membership)) {
      if (lastGap.has(id)) continue;
      const gap = resolve(id, 0);
      if (gap != null) fresh.set(id, round2(gap + (lineGain.get(id) ?? 0)));
    }
    return takeSnapshot(km, { record: false, membership, fresh });
  };

  const momentFor = (event, extra = {}) => {
    const p = event.params ?? {};
    const km = placeKm(event);
    const span = spanOf(event);
    const eventTime = finite(p.exact_time);
    const raceTime = eventTime ?? (span ? null : leaderTimeAt(story, km));
    return {
      type: event.type,
      key: `story.${event.type}`,
      km: span ? span.from : round2(km),
      ...(span ? { km_span: span, recorded_km: recordedKm(event) } : {}),
      race_time_s: raceTime,
      time_source: eventTime != null ? "event" : raceTime != null ? "leader_line" : null,
      importance: "detail",
      data: cleanParams(p),
      ...extra,
    };
  };

  const moments = [];
  /** Kørte rytteren med, da gruppen blev dannet, og forlod den på samme stykke, sluttede gruppen måske dér. */
  const closeLeftSpans = (briefly) => {
    for (const { span, at } of briefly) {
      if (openSpans.get(span.group_id) !== span || m.groups.get(span.group_id)?.size) continue;
      const [rider, km] = [...at].reduce((last, x) => (x[1] > last[1] ? x : last));
      span.to_km = round2(Math.max(span.from_km, km));
      span.into_group_id = m.placed.get(rider) ?? null;
      openSpans.delete(span.group_id);
      spans.push(span);
    }
  };
  const regroupCatches = history.regroupCatches;
  const kmGroups = new Map();
  for (const event of ordered) {
    const km = recordedKm(event);
    if (!kmGroups.has(km)) kmGroups.set(km, []);
    kmGroups.get(km).push(event);
  }

  for (const [km, atKm] of [...kmGroups.entries()].sort((a, b) => a[0] - b[0])) {
    const briefly = []; // grupper dannet her, som en rytter nåede at køre i, før han forlod dem
    for (const event of atKm) {
      const p = event.params ?? {};
      const then = ridersUntil(event, left, placeKm(event)); // som gruppen var, da det skete
      if (event.type === "breakaway_caught") {
        const caught = ids(p.rider_ids);
        const morningCaught = caught.filter((id) => morning.has(id));
        // Jagtgruppen før kontakten (egen replay): rummer den kun udbrydere, er
        // det en samling i udbruddet. Resten (feltet) rummer altid andre.
        const chaseId = str(p.chase_group_id);
        const chasers = chaseId && chaseId !== m.restId ? [...(m.groups.get(chaseId) ?? [])].filter((id) => !caught.includes(id)) : [];
        const escapeesOnly = chasers.length > 0 && chasers.every((id) => morning.has(id));
        let key = "story.breakaway_caught";
        if (regroupCatches.has(event) || escapeesOnly) key = "story.breakaway_regrouped";
        else if (morningCaught.length === 0) key = "story.group_caught";
        moments.push(momentFor(event, { key, importance: key === "story.breakaway_caught" ? "key" : "detail" }));
      } else if (!SKIPPED_TYPES.has(event.type)) {
        // Havde alle på listen forladt gruppen forinden, skete det ikke.
        const nobody = left.has(event) && namedRiders(then.params).length === 0;
        const moment = nobody ? null : describeMoment(then, momentFor, m);
        if (moment) moments.push(moment);
      }
      const opened = trackSpans(then);
      applyMembership(m, event);
      const soonGone = then === event ? [] : namedRiders(then.params).filter((id) => !m.abandoned.has(id) && !m.groups.get(p.group_id)?.has(id));
      for (const span of opened) {
        if (!span) continue;
        const joins = event.type !== "group_merged" && span.group_id === p.group_id ? soonGone : [];
        span.rider_ids = [...(m.groups.get(span.group_id) ?? []), ...joins].sort();
        if (joins.length) briefly.push({ span, at: new Map([...left.get(event).at].filter(([id]) => joins.includes(id))) });
      }
      opened.forEach((span) => startAtIncident(span, ordered, m.inferred));
      if (event.params && str(p.group_id) && finite(p.exact_time) != null && event.type !== "incident") {
        const leader = leaderTimeAt(story, placeKm(event));
        if (leader != null) {
          const gap = round2(Math.max(0, finite(p.exact_time) - leader));
          // Kun målinger på et tjekpunkt indgår i snapshots; inde i et segment
          // er det kun hændelsens egen tid. En indhentning/sammenlægning måler
          // den gruppe der forsvinder (eller en afgjort indhentning på stregen,
          // groups.ts), så den er aldrig en gruppe-måling (CodeRabbit).
          const live = (m.groups.get(p.group_id)?.size ?? 0) > 0 || p.group_id === m.restId;
          if (event.type === "gap_update"
            || (Math.abs(placeKm(event) - km) < 1e-6 && live && event.type !== "breakaway_caught" && event.type !== "group_merged")) {
            observations.push({ km, group_id: p.group_id, gap });
          }
        }
      }
    }
    closeLeftSpans(briefly);
    const hasCheckpoint = atKm.some((e) => e.type === "gap_update" || e.type === "finish" || e.type === "stage_start");
    if (timeTrial) continue;
    if (!hasCheckpoint) {
      // Motoren melder ikke et uændret hul, så en top/spurt kan mangle en
      // gap_update. Kontrolpunktet får tilstanden PÅ passagen: grupperne som
      // de er efter loggen til og med dette sande km (passageState), hullerne
      // båret fra sidste melding. Aldrig et senere snapshot (det er fremtid).
      if (atKm.some((e) => PASSAGES.has(e.type))) passageStates.set(round2(km), passageState(km));
      continue;
    }
    const previous = new Map(lastGap);
    const snapshot = takeSnapshot(km);
    for (const g of snapshot.groups) lastGap.set(g.group_id, { km, gap: g.gap_s });
    // #6469: hul der flytter sig over tærsklen uden en forklarende hændelse.
    const explained = (fromKm, groupId, leaderIds) => ordered.some((e) => {
      const rk = recordedKm(e);
      if (!(rk > fromKm && rk <= km) || !STRUCTURE_TYPES.has(e.type)) return false;
      const ep = e.params ?? {};
      const touched = [ep.group_id, ep.into_group_id, ep.chase_group_id, ep.source_group_id, ep.from_group_id].filter(Boolean);
      return touched.some((id) => id === groupId || leaderIds.has(id));
    });
    const leaderIds = new Set(snapshot.groups.filter((g) => g.gap_s === 0).map((g) => g.group_id));
    // Løbets hul er hullet mellem fronten og den første gruppe bag den.
    const firstChaseId = snapshot.groups.find((g) => g.gap_s > 0)?.group_id ?? null;
    for (const g of snapshot.groups) {
      const prev = previous.get(g.group_id);
      if (!prev || g.gap_source !== "reported") continue;
      const delta = round2(g.gap_s - prev.gap);
      if (Math.abs(delta) < GAP_CHANGE_EXPLAIN_SECONDS) continue;
      const prevLeaders = new Set((snapshotsByKm.get(round2(prev.km))?.groups ?? []).filter((x) => x.gap_s === 0).map((x) => x.group_id));
      const allLeaders = new Set([...leaderIds, ...prevLeaders]);
      if (explained(prev.km, g.group_id, allLeaders)) continue;
      const terrain = ordered.filter((e) => PASSAGES.has(e.type) && recordedKm(e) > prev.km && recordedKm(e) <= km)
        .map((e) => ({ type: e.type, km: placeKm(e), name: e.params?.name ?? null, category: e.params?.category ?? null }));
      moments.push({
        type: "gap_change",
        key: delta > 0 ? "story.gap_grew" : "story.gap_shrank",
        km: round2(prev.km),
        km_span: { from: round2(prev.km), to: round2(km) },
        recorded_km: round2(km),
        race_time_s: snapshot.leader_time_s,
        time_source: snapshot.leader_time_s != null ? "leader_line" : null,
        importance: g.group_id === firstChaseId || g.includes_rest ? "key" : "detail",
        data: {
          group_id: g.group_id,
          group_size: g.size,
          includes_rest: g.includes_rest,
          gap_before_s: prev.gap,
          gap_after_s: g.gap_s,
          delta_s: delta,
          front_group_ids: [...leaderIds].sort(),
          terrain,
        },
      });
    }
  }

  story.snapshots = [...snapshotsByKm.values()].sort((a, b) => a.km - b.km);
  story.moments = moments
    .map((moment, i) => ({ moment, i }))
    .sort((a, b) => a.moment.km - b.moment.km || Number(Boolean(a.moment.km_span)) - Number(Boolean(b.moment.km_span)) || a.i - b.i)
    .map(({ moment }) => moment);
  story.group_spans = timeTrial ? [] : [...spans, ...openSpans.values()]
    .sort((a, b) => a.from_km - b.from_km || a.group_id.localeCompare(b.group_id))
    .map((span) => (lateJoins.has(span.group_id) ? { ...span, late_joins: lateJoins.get(span.group_id) } : span));
  if (!timeTrial && finishKm != null) settleFinishOnResults(story, story.snapshots, snapshotsByKm.get(round2(finishKm)), results);
  story.checkpoints = buildCheckpoints(ordered, story, passageStates);
  story.breakaway = breakawaySummary(history, results);
  return story;
}

/**
 * #7900: målbilledet er etaperesultatet. Motoren melder kun hullet for nogle af
 * grupperne ved målet, så uden dette står en gruppe på sit sidst bårne hul, og
 * en rytter der tabte tid i resultatet står stadig i sin gruppe. Med resultatets
 * huller bliver målets grupper til rytterne samlet på samme hul i resultatet.
 * En gruppe beholder sit id på det hul, hvor flest af dens ryttere endte. Kun
 * visning: tidslinjen og motoren røres ikke. Uden huller på alle rækker (ældre
 * kaldere, mangelfuldt resultat) står motorens målbillede urørt.
 *
 * Motorens billede bliver stående lige før stregen, så filmen ikke glider mod
 * resultatet hen over den sidste strækning: skiftet sker på målstregen.
 * @param {any} story
 * @param {any[]} snapshots
 * @param {any} snapshot
 * @param {any} results
 */
function settleFinishOnResults(story, snapshots, snapshot, results) {
  const rows = (Array.isArray(results) ? results : []).filter((row) => typeof row?.rider_id === "string");
  if (!snapshot || !rows.length || rows.some((row) => finite(row.gap_s) == null)) return;
  const finishIndex = snapshots.indexOf(snapshot);
  const previous = snapshots[finishIndex - 1] ?? null;
  const justBeforeKm = round2(snapshot.km - 0.01);
  if (previous && justBeforeKm > previous.km) {
    const leaderBefore = leaderTimeAt(story, justBeforeKm);
    // Tilstanden på vejen, ikke målets grupper: en gruppe der først smelter sammen
    // på stregen, skal stadig være der lige før den.
    const groups = groupsBetween(story, previous, snapshot, justBeforeKm).map(({ meta, gap }) => {
      const gapS = Math.max(0, gap);
      return { ...meta, gap_s: gapS, time_s: leaderBefore == null ? null : round2(leaderBefore + gapS) };
    });
    snapshots.splice(finishIndex, 0, { ...snapshot, km: justBeforeKm, leader_time_s: leaderBefore, groups });
  }
  const out = new Set(snapshot.out_rider_ids);
  const finishers = rows.filter((row) => !out.has(row.rider_id));
  const ownerOf = new Map(snapshot.groups.flatMap((g) => g.rider_ids.map((id) => [id, g])));
  const rest = snapshot.groups.find((g) => g.includes_rest) ?? null;

  const clusters = new Map(); // hul i resultatet -> { gap, riders, from: Map(gruppe -> antal) }
  for (const { rider_id: id, gap_s: gapS } of finishers) {
    const gap = round2(Math.max(0, gapS));
    const cluster = clusters.get(gap) ?? { gap, riders: [], from: new Map() };
    clusters.set(gap, cluster);
    cluster.riders.push(id);
    const owner = ownerOf.get(id) ?? rest;
    if (owner) cluster.from.set(owner.group_id, (cluster.from.get(owner.group_id) ?? 0) + 1);
  }

  // Hver gruppe gør krav på sit tungeste hul; den største gruppe vælger først.
  const totals = snapshot.groups
    .map((g) => ({ g, total: [...clusters.values()].reduce((sum, c) => sum + (c.from.get(g.group_id) ?? 0), 0) }))
    .filter(({ total }) => total > 0)
    .sort((a, b) => b.total - a.total || a.g.gap_s - b.g.gap_s || a.g.group_id.localeCompare(b.g.group_id, "en-US"));
  const claimedBy = new Map();
  for (const { g } of totals) {
    const home = [...clusters.values()]
      .filter((c) => c.from.has(g.group_id))
      .sort((a, b) => b.from.get(g.group_id) - a.from.get(g.group_id) || a.gap - b.gap)[0];
    if (!claimedBy.has(home)) claimedBy.set(home, g);
  }

  const leaderTime = snapshot.leader_time_s;
  snapshot.groups = [...clusters.values()].map((cluster) => {
    const claimed = claimedBy.get(cluster) ?? null;
    const includesRest = claimed?.includes_rest === true;
    // Resten forbliver implicit; kun ryttere fra en navngiven gruppe står på listen.
    const riderIds = (includesRest ? cluster.riders.filter((id) => ownerOf.has(id)) : cluster.riders).sort();
    return {
      group_id: claimed?.group_id ?? `finish-gap-${cluster.gap}`,
      rider_ids: riderIds,
      size: cluster.riders.length,
      includes_rest: includesRest,
      members_inferred: claimed?.members_inferred ?? false,
      gap_s: cluster.gap,
      time_s: leaderTime == null ? null : round2(leaderTime + cluster.gap),
      gap_source: "result",
    };
  }).sort((a, b) => a.gap_s - b.gap_s || a.group_id.localeCompare(b.group_id, "en-US"));
  const finished = new Set(finishers.map((row) => row.rider_id));
  snapshot.pending_rider_ids = snapshot.pending_rider_ids.filter((id) => !finished.has(id));
}

/** #7900: resultatets viste tid ("+m:ss", "+h:mm:ss") som sekunder; null ellers. */
export function resultGapSeconds(value) {
  if (typeof value !== "string") return null;
  const match = /^\+?\s*(\d+(?::\d{1,2}){0,2})$/.exec(value.trim());
  return match ? match[1].split(":").map(Number).reduce((total, part) => total * 60 + part, 0) : null;
}

function describeMoment(event, momentFor, m) {
  const p = event.params ?? {};
  switch (event.type) {
    case "breakaway_formed":
    case "breakaway_survived":
    case "sprint_decided":
    case "favorite_crack":
    case "gc_change":
    case "finish":
      return momentFor(event, { importance: "key" });
    case "breakaway_dropped":
    case "breakaway_attempt":
    case "own_riders_ahead":
    case "gc_reaction":
    case "weather":
    case "stage_start":
    case "jury_reinstated":
    case "outside_time_limit":
      return momentFor(event);
    case "kom_passage": {
      const major = ["HC", "1", "2"].includes(String(p.category ?? ""));
      return momentFor(event, { importance: major ? "key" : "detail" });
    }
    case "intermediate_sprint":
      return momentFor(event);
    case "incident":
      return momentFor(event, { importance: p.outcome === "protected_three_km_rule" ? "detail" : "key" });
    case "finale_attack":
      if (BOOKKEEPING_ATTACK_KINDS.has(p.kind) || namedRiders(p).length === 0) return null;
      // Siden læser altid `data.rider_ids` (også når motoren skrev ental).
      return momentFor(event, { importance: "key", data: { ...cleanParams(p), rider_ids: namedRiders(p) } });
    case "peloton_splits": {
      // Et split fra gruppen der kører forrest/resten er en selektion; et split
      // inde i en gruppetto er en detalje.
      const source = str(p.source_group_id);
      const major = !String(p.group_id ?? "").startsWith("gruppetto") || source === m.restId;
      return momentFor(event, { key: "story.split", importance: major ? "key" : "detail" });
    }
    case "group_merged": {
      // Målstregens placerings-bogføring (finale-*) er ingen hændelse på vejen.
      if (String(p.into_group_id ?? "").startsWith("finale-")) return null;
      return momentFor(event, { key: "story.groups_joined" });
    }
    default:
      return momentFor(event);
  }
}

function buildCheckpoints(ordered, story, passageStates) {
  const points = ordered.filter((e) => PASSAGES.has(e.type) || e.type === "finish");
  return points.map((event) => {
    const km = placeKm(event);
    const recorded = recordedKm(event);
    // Tilstanden PÅ passagen: et snapshot på samme km, ellers tilstanden der
    // blev taget ved passagen, ellers det seneste snapshot før (båret). Aldrig
    // et senere snapshot: det ville give passagen fremtidens huller.
    const snapshot = story.snapshots.find((s) => Math.abs(s.km - recorded) < 1e-6)
      ?? passageStates.get(round2(recorded))
      ?? [...story.snapshots].reverse().find((s) => s.km <= recorded) ?? null;
    const leaderTime = leaderTimeAt(story, km);
    const front = snapshot?.groups.find((g) => g.gap_s === 0) ?? snapshot?.groups[0] ?? null;
    return {
      kind: event.type === "kom_passage" ? "climb" : event.type === "intermediate_sprint" ? "sprint" : "finish",
      km: round2(km),
      name: event.params?.name ?? null,
      category: event.params?.category ?? null,
      top: Array.isArray(event.params?.top) ? event.params.top : [],
      leader_time_s: leaderTime,
      leader_group_id: front?.group_id ?? null,
      leader_rider_ids: front?.rider_ids ?? [],
      groups: (snapshot?.groups ?? []).map((g) => ({ ...g, time_s: leaderTime == null ? null : round2(leaderTime + g.gap_s) })),
      groups_from_km: snapshot?.km ?? null,
      // true = ingen gap_update på passagens km: hullerne er båret fra sidste melding.
      interpolated: !story.snapshots.some((s) => Math.abs(s.km - recorded) < 1e-6),
      out_rider_ids: snapshot?.out_rider_ids ?? [],
      pending_rider_ids: snapshot?.pending_rider_ids ?? [],
    };
  });
}

/**
 * Etapens målresultat og startliste til buildRaceStory ud fra race_results-
 * rækker, med samme valg som etapesidens mærker (RaceDetailPage +
 * raceParticipationMarkers.historyForStage): etapens `stage`-rækker, og for et
 * endagsløb (etape 1) uden etape-rækker dets `gc`-rækker. Så afgør serverens
 * `story.breakaway` udbrydernes udfald med samme svar som mærkerne.
 * @param {Array<{rider_id?: string|null, rank?: number|null, result_type?: string|null, stage_number?: number|null, finish_time?: string|null}>|null} rows
 * @param {number} stageNumber
 * @returns {{results: Array<{rider_id: string, rank: number, gap_s?: number}>, startlist: string[]}}
 */
export function storyInputsFromResults(rows, stageNumber) {
  const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
  const onStage = (row) => row.stage_number === stageNumber || (stageNumber === 1 && row.stage_number == null);
  const stageRows = list.filter((row) => row.result_type === "stage" && onStage(row));
  const dayRows = stageRows.length ? stageRows : stageNumber === 1 ? list.filter((row) => row.result_type === "gc") : [];
  /** @type {Array<{rider_id: string, rank: number, gap_s?: number}>} */
  const results = [];
  /** @type {Set<string>} */
  const riderIds = new Set();
  for (const row of dayRows) {
    const { rider_id: riderId, rank } = row;
    if (typeof riderId === "string" && riderId.length > 0) riderIds.add(riderId);
    if (typeof riderId !== "string" || typeof rank !== "number") continue;
    const gap = resultGapSeconds(row.finish_time);
    results.push(gap == null ? { rider_id: riderId, rank } : { rider_id: riderId, rank, gap_s: gap });
  }
  const startlist = [...riderIds];
  return { results, startlist };
}

function breakawaySummary(history, results) {
  if (history.morningRiderIds.size === 0) return null;
  const ahead = Array.isArray(results) && results.length ? nonEscapeeAheadByRider(history, results) : null;
  const outcomes = {};
  for (const id of [...history.morningRiderIds].sort()) {
    outcomes[id] = settleBreakawayOutcome(history.riders.get(id), ahead ? (ahead.get(id) ?? null) : null);
  }
  return { morning_rider_ids: [...history.morningRiderIds].sort(), outcomes };
}

/**
 * Hullet for én rytter ved et kontrolpunkt: hans gruppe, hul til føreren og
 * tid. Ryttere uden eksplicit gruppe kører i resten (`includes_rest`). null når
 * rytteren er udgået eller loggen ikke kender hans gruppe.
 */
export function checkpointGapForRider(checkpoint, riderId) {
  if (!checkpoint || !riderId) return null;
  // En udgået rytter er aldrig i resten og har hverken mellemtid eller måltid.
  if (Array.isArray(checkpoint.out_rider_ids) && checkpoint.out_rider_ids.includes(riderId)) return null;
  const explicit = checkpoint.groups.find((g) => g.rider_ids.includes(riderId));
  // Et uheldsoffer uden kendt gruppe endnu er ikke i resten: hullet er ukendt.
  if (!explicit && Array.isArray(checkpoint.pending_rider_ids) && checkpoint.pending_rider_ids.includes(riderId)) return null;
  const group = explicit ?? checkpoint.groups.find((g) => g.includes_rest) ?? null;
  if (!group) return null;
  return { group_id: group.group_id, gap_s: group.gap_s, time_s: group.time_s, in_front: group.gap_s === 0, via_rest: !explicit };
}

/**
 * #7705: de af `riderIds` der kom i mål efter feltet. Feltet er den største
 * gruppe på samme hul i resultatet (ved lige store grupper den forreste), så en
 * rytter der sad i feltet bag et udbrud ikke tæller som en der tabte tid.
 * @param {Array<{rider_id: string, gap_s: number|null}>} rows målresultatet med hul til vinderen
 * @param {Iterable<string>} riderIds
 * @returns {string[]}
 */
export function ridersBehindField(rows, riderIds) {
  const gapOf = new Map();
  const sizes = new Map();
  for (const row of rows ?? []) {
    const gap = finite(row?.gap_s);
    if (gap == null) continue;
    gapOf.set(row.rider_id, gap);
    sizes.set(gap, (sizes.get(gap) ?? 0) + 1);
  }
  const biggest = [...sizes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  if (!biggest) return [];
  const field = biggest[0];
  return [...riderIds].filter((id) => gapOf.has(id) && gapOf.get(id) - field >= GAP_CHANGE_EXPLAIN_SECONDS);
}

function lerp(fromKm, fromGap, toKm, toGap, km) {
  if (Math.abs(toKm - fromKm) < 1e-9) return round2(toGap);
  return round2(fromGap + ((toGap - fromGap) * (km - fromKm)) / (toKm - fromKm));
}

/**
 * Er rytteren udgået på eller før km? Snapshot a kender kun udgåede frem til a;
 * resten står i historiens egne linjer (uheld med udgåelse, uden for tidsgrænsen),
 * på det sted de skete. Kendes stedet kun som et km-spænd, gælder spændets start:
 * en rytter der måske allerede er ude, vises aldrig.
 */
export function riderOutBy(story, a) {
  const outKm = new Map();
  const note = (id, km) => { if (id && !(outKm.get(id) <= km)) outKm.set(id, km); };
  for (const moment of story.moments ?? []) {
    if (moment.type === "incident" && moment.data?.outcome === "abandoned") note(str(moment.data.rider_id), moment.km);
    else if (moment.type === "outside_time_limit") for (const id of ids(moment.data?.rider_ids)) note(id, moment.km);
  }
  const atA = new Set(a.out_rider_ids ?? []);
  return (/** @type {string} */ id, /** @type {number} */ km) => atA.has(id) || (outKm.get(id) ?? Infinity) <= km + 1e-9;
}

/**
 * Gruppernes hul ved et km mellem to snapshots (a <= km < b). Frame-medlemskab
 * bygges fra tilstanden FØR km (snapshot a) og den registrerede levetid
 * (`group_spans`, på hændelsens sande km), aldrig ved at projicere næste
 * snapshot baglæns. Levetiderne afspilles i km-orden fra a til km:
 *   - et split/en dannelse (fra `from_km`, også på selve a's km når hændelsen
 *     først er stemplet efter a) flytter gruppens ryttere (`rider_ids`) ud af
 *     den gruppe de kørte i; en unavngiven rytter kørte i resten;
 *   - en sammenlægning (efter `to_km`) flytter gruppens ryttere ind i gruppen
 *     den smelter ind i, så hver rytter tæller i præcis én gruppe;
 *   - en gruppe der både opstår og forsvinder mellem a og b, er på vejen i
 *     hele sin levetid, selv om ingen af de to snapshots kender den.
 * Hullet: en gruppe i både a og b interpoleres lineært; en gruppe der opstår,
 * starter i gruppen den kom fra; en gruppe der forsvinder, lukker lineært ind
 * på gruppen den smelter ind i på sit merge-punkt. En gruppe uden registreret
 * split/merge vises kun hvor loggen kender den.
 */
function groupsBetween(story, a, b, km) {
  const lateJoinsOf = (/** @type {any} */ span) => span.late_joins ?? [];
  const EPS = 1e-9;
  const spans = Array.isArray(story.group_spans) ? story.group_spans : [];
  const inA = new Map(a.groups.map((g) => [g.group_id, g]));
  const inB = new Map(b.groups.map((g) => [g.group_id, g]));
  // Gruppens levetid der dækker x (den senest startede, hvis id'et genbruges).
  const covering = (id, x) => {
    let best = null;
    for (const s of spans) {
      if (s.group_id !== id || s.from_km > x + EPS || (s.to_km != null && s.to_km < x - EPS)) continue;
      if (!best || s.from_km >= best.from_km) best = s;
    }
    return best;
  };
  // Linjens hul ved x for en gruppe der er på vejen i intervallet.
  const gapAt = (id, x, depth = 0) => {
    if (!id || depth > 8) return null;
    const ga = inA.get(id); const gb = inB.get(id);
    const s = covering(id, x);
    let from = null;
    if (ga && (!s || s.from_km <= a.km + EPS)) from = { km: a.km, gap: ga.gap_s };
    else if (s) from = { km: s.from_km, gap: (s.source_group_id ? gapAt(s.source_group_id, s.from_km, depth + 1) : null) ?? gb?.gap_s ?? null };
    let to = null;
    if (gb && (!s || s.to_km == null || s.to_km >= b.km - EPS)) to = { km: b.km, gap: gb.gap_s };
    else if (s && s.to_km != null && s.to_km <= b.km + EPS) to = { km: s.to_km, gap: (s.into_group_id ? gapAt(s.into_group_id, s.to_km, depth + 1) : null) ?? from?.gap ?? null };
    if (from?.gap == null && to?.gap == null) return ga?.gap_s ?? gb?.gap_s ?? null;
    if (from?.gap == null) return round2(to.gap);
    if (to?.gap == null) return round2(from.gap);
    return lerp(from.km, from.gap, to.km, to.gap, x);
  };

  // Medlemskabet ved km: a, plus levetidernes overgange i (a, km].
  const state = new Map(a.groups.map((g) => [g.group_id, { meta: g, riders: new Set(g.rider_ids), size: g.size, includes_rest: g.includes_rest }]));
  const isOutBy = riderOutBy(story, a);
  const gone = new Set([...(a.out_rider_ids ?? []), ...(a.pending_rider_ids ?? [])]);
  const transitions = [];
  for (const s of spans) {
    if (s.to_km != null && s.to_km < s.from_km - EPS) continue; // ingen levetid på vejen
    if (s.from_km >= a.km - EPS && s.from_km <= km + EPS) transitions.push({ km: s.from_km, order: 0, span: s });
    if (s.to_km != null && s.to_km >= a.km - EPS && s.to_km < km - EPS) transitions.push({ km: s.to_km, order: 2, span: s });
    for (const join of lateJoinsOf(s)) if (join.km >= a.km - EPS && join.km <= km + EPS) transitions.push({ km: join.km, order: 1, span: s, join });
  }
  transitions.sort((x, y) => x.km - y.km || x.order - y.order);
  const shrink = (g) => { if (g.size != null) g.size = Math.max(g.riders.size, g.size - 1); };
  for (const { order, span, join } of orderMergeChains(transitions)) {
    if (join) {
      const target = state.get(span.group_id);
      if (!target) continue;
      for (const r of join.rider_ids) {
        // Som medlemskabet: den udgåede kører aldrig igen, uheldsofferet er ude af resten og får sin plads her.
        if (isOutBy(r, join.km)) continue;
        const holder = [...state.values()].find((g) => g.riders.has(r)) ?? (gone.has(r) ? null : [...state.values()].find((g) => g.includes_rest));
        if (holder === target) continue;
        if (holder) { holder.riders.delete(r); shrink(holder); }
        target.riders.add(r);
        if (target.size != null) target.size += 1;
      }
    } else if (order === 0) {
      // Allerede på vejen i a (dannet før a): intet at flytte.
      if (state.has(span.group_id)) continue;
      const riders = Array.isArray(span.rider_ids) ? span.rider_ids : (inB.get(span.group_id)?.rider_ids ?? []);
      for (const r of riders) {
        const holder = [...state.values()].find((g) => g.riders.has(r));
        if (holder) { holder.riders.delete(r); shrink(holder); continue; }
        if (gone.has(r)) continue;
        const rest = [...state.values()].find((g) => g.includes_rest);
        if (rest) shrink(rest);
      }
      const meta = inB.get(span.group_id) ?? { group_id: span.group_id, rider_ids: [], size: 0, includes_rest: false, members_inferred: false };
      state.set(span.group_id, { meta, riders: new Set(riders), size: riders.length, includes_rest: false, born: span });
    } else {
      const from = state.get(span.group_id);
      if (!from || !span.into_group_id) continue;
      const into = state.get(span.into_group_id)
        ?? { meta: inB.get(span.into_group_id) ?? { group_id: span.into_group_id, rider_ids: [], size: 0, includes_rest: false, members_inferred: false }, riders: new Set(), size: 0, includes_rest: false };
      for (const r of from.riders) into.riders.add(r);
      into.size = into.size == null || from.size == null ? null : into.size + from.size;
      into.includes_rest = into.includes_rest || from.includes_rest;
      state.delete(span.group_id);
      state.set(span.into_group_id, into);
    }
  }

  const out = [];
  for (const [id, g] of state) {
    const s = covering(id, km);
    if (!inB.has(id) || (s && s.to_km != null && s.to_km < b.km - EPS)) {
      // Forsvinder før b: kun på vejen indtil sit registrerede merge-punkt.
      // Opstået uden kendt endeligt udfald: ukendt, vises ikke.
      if (!s || s.to_km == null || s.to_km > b.km + EPS) continue;
    }
    if (g.size === 0 && !g.includes_rest) continue;
    const gap = gapAt(id, km);
    if (gap == null) continue;
    out.push({ meta: { ...g.meta, rider_ids: [...g.riders].sort(), size: g.size, includes_rest: g.includes_rest }, gap });
  }
  return out;
}

/**
 * Replay-frames: gruppernes hul (og afstand i km) til føreren ved hvert
 * tjekpunkt og pr. km over de sidste `finaleKm` km. Mellem to tjekpunkter
 * interpoleres lineært (motorens konstante tempo pr. interval), og en gruppe
 * er på vejen fra sit split-punkt til sit merge-punkt (groupsBetween).
 * Afstanden i km er den strækning føreren havde kørt, da gruppen var her
 * (hullet i tid tilbage på førerlinjen), så den aldrig springer baglæns.
 */
export function replayFrames(story, { finaleKm = REPLAY_FINALE_KM, stepKm = 1 } = {}) {
  if (!story?.snapshots?.length || story.distance_km == null) return [];
  const kms = new Set(story.snapshots.map((s) => s.km));
  const end = story.distance_km;
  for (let km = Math.max(0, end - finaleKm); km < end - 1e-9; km += stepKm) kms.add(round2(km));
  kms.add(round2(end));
  const ordered = [...kms].filter((km) => km >= 0 && km <= end + 1e-9).sort((a, b) => a - b);
  const snaps = story.snapshots;
  return ordered.map((km) => {
    const leader = leaderTimeAt(story, km);
    let a = null; let b = null;
    for (const s of snaps) { if (s.km <= km + 1e-9) a = s; else { b = s; break; } }
    let rows;
    if (!a) rows = [];
    else if (Math.abs(a.km - km) < 1e-6 || !b) rows = Math.abs(a.km - km) < 1e-6 ? a.groups.map((g) => ({ meta: g, gap: g.gap_s })) : [];
    else rows = groupsBetween(story, a, b, km);
    const groups = rows
      .map(({ meta, gap }) => ({ group_id: meta.group_id, size: meta.size, includes_rest: meta.includes_rest, gap_s: Math.max(0, gap), km_behind: leader == null ? null : round2(Math.max(0, km - leaderKmAt(story.leader_line, leader - Math.max(0, gap)))) }))
      .sort((x, y) => x.gap_s - y.gap_s || x.group_id.localeCompare(y.group_id));
    return { km, leader_time_s: leader, groups };
  });
}

/**
 * Førerens km ved race-tid t (konstant tempo mellem tjekpunkter). Eneste
 * kilde til "hvor er en gruppe", brugt af både replayFrames og filmen i
 * frontend, så de to aldrig kan være uenige.
 */
export function leaderKmAt(line, t) {
  if (!line?.length) return 0;
  if (t <= line[0].time) return line[0].km;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    if (b.time >= t) return b.time === a.time ? b.km : a.km + ((b.km - a.km) * (t - a.time)) / (b.time - a.time);
  }
  return line[line.length - 1].km;
}
