// #8045 · Angrebets forløb fortalt kronologisk (design: docs/superpowers/specs/2026-11-12-8045-angrebsforloeb-design.md).
//
// Ren læser af en etapes gemte løbslog (race_stage_timelines.events, version 2). Den
// rører ikke motoren og opfinder intet: hver hændelse her er en hændelse motoren
// allerede har skrevet, med motorens eget punkt (km) og, når motoren har den, sin
// egen løbstid. Uden tid står hændelsen uden ur. Uden punkt vises den ikke.
//
// Faserne følger designets kontrakt (afsnit 2, trin A):
//   started    et dokumenteret forsøg, også når gruppen straks følger.
//   away       første synlige adskillelse fra gruppen, han angreb fra (motorens split-punkt).
//   checkpoint forspringet ved en ægte motorgrænse, mens han stadig er adskilt.
//   bridged    han når en gruppe foran.
//   caught     gruppen, han angreb fra, får kontakt igen (motorens kontaktpunkt).
//   dropped    gruppen, han angreb fra, kører fra ham (knæk, kræfterne slap op, eller tempoet).
//   held       han ligger stadig foran gruppen ved toppen eller i mål; afstanden er målt.
//   failed     et angreb på stigningen, der aldrig gav et hul (failedClimbAttacks8045).
//   partly     han kørte fra de fleste i sin gruppe, men ikke fra alle (climbAttackOutcomes8045).
//   cracked    han knækkede på stigningen, og angrebets forløb siger det ikke (climbAttackOutcomes8045).
//   gained     det, et angreb på en nedkørsel gav, målt for enden af den (descentGains8045).
//   level      han kom aldrig væk og når toppen/målet med gruppen (ingen tidsgevinst at fortælle).
//
const EPS_KM = 0.051;
// Loggens afstande er afrundet til hundrededele.
const EPS_GAIN = 0.02;

function num(v) {
  if (typeof v !== "number" && (typeof v !== "string" || !v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function validId(id) {
  return typeof id === "string" && id.trim().length > 0;
}

function idsOf(v) {
  return Array.isArray(v) ? v.filter(validId) : [];
}

/**
 * Afstanden i hele sekunder. Gruppelinjen og resultatlisten runder hver gruppes afstand til fronten;
 * forskellen regnes af de samme hele tal, så filmen aldrig siger et sekund mere eller mindre end dem.
 */
function shownGap(ahead, behind, front) {
  if (front == null) return Math.round(behind - ahead);
  return Math.max(1, Math.round(round2(behind - front)) - Math.round(round2(ahead - front)));
}

/** Motorens punkt for hændelsen: det præcise sted, ellers segmentgrænsen. */
export function placeKm(e) {
  return num(e?.params?.exact_km) ?? num(e?.km) ?? NaN;
}

function placeTime(e) {
  const time = num(e?.params?.exact_time);
  return time != null && time >= 0 ? time : null;
}

// Et split uden eget ur kan beskrive samme afsæt. Uden fælles id
// kræves samme gruppe og en kilde, der ikke modsiger afsættet.
export function startForUntimedSplit8045(split, id, starts) {
  const p = split.params ?? {};
  if (placeTime(split) != null || p.cause !== "attack" || (num(p.gap_seconds) ?? 0) > 0) return null;
  return starts.find((e) => {
    const a = e?.params;
    if (e?.type !== "attack_story" || a?.phase !== "started" || a.rider_id !== id
      || placeKm(e) !== placeKm(split) || placeTime(e) == null) return false;
    if (validId(p.attack_id) && validId(a.attack_id)) return p.attack_id === a.attack_id;
    return validId(p.group_id) && p.group_id === a.group_id
      && (!validId(a.reference_group_id) || !validId(p.source_group_id) || a.reference_group_id === p.source_group_id);
  }) ?? null;
}

function stageClimbs(climbs, distanceKm) {
  const valid = [];
  for (const c of Array.isArray(climbs) ? climbs : []) {
    const crest = num(c?.crest_km);
    const length = num(c?.length_km);
    if (crest == null || crest <= 0 || length == null || !(length > 0)) continue;
    if (distanceKm != null && crest > distanceKm + EPS_KM) continue;
    valid.push({ crest, foot: round2(Math.max(0, crest - length)), name: typeof c.name === "string" && c.name.trim() ? c.name.trim() : null });
  }
  return valid.sort((a, b) => a.crest - b.crest);
}

/** Den sidste stigning (højeste top-km) og dens fod. null uden stigninger. */
export function lastClimb8045(climbs, distanceKm) {
  return stageClimbs(climbs, distanceKm).at(-1) ?? null;
}

// Rekonstruér kun de medlemskaber, loggen flytter.
class Road {
  constructor(fieldCount) {
    this.fieldCount = fieldCount;
    this.memberOf = new Map();
    this.members = new Map();
    this.gaps = new Map();
    this.rest = "peloton-0";
    this.alive = new Set([this.rest]);
    /** Gruppen, en gruppe er kørt op i. */
    this.joined = new Map();
  }

  /** Gruppen, der nu kører med navnets ryttere. En gruppe, der er kørt op i en anden, findes ikke mere. */
  nowIn(groupId) {
    let now = groupId;
    while (this.joined.has(now)) now = this.joined.get(now);
    return now;
  }

  groupOf(riderId) {
    return this.memberOf.has(riderId) ? this.memberOf.get(riderId) : this.rest;
  }

  forget(riderId) {
    this.members.get(this.groupOf(riderId))?.delete(riderId);
    // Efter et uheld er rytteren heller ikke en del af det implicitte restfelt.
    this.memberOf.set(riderId, null);
  }

  size(groupId) {
    const explicit = this.members.get(groupId)?.size ?? 0;
    if (groupId !== this.rest) return explicit;
    return explicit + Math.max(0, this.fieldCount - this.memberOf.size);
  }

  largest() {
    /** @type {string | null} */
    let best = null;
    let bestSize = -1;
    for (const g of this.alive) {
      if (g !== this.rest && g.startsWith("breakaway")) continue;
      const s = this.size(g);
      if (s > bestSize || (s === bestSize && (this.gaps.get(g) ?? Infinity) < (this.gaps.get(best) ?? Infinity))) {
        best = g;
        bestSize = s;
      }
    }
    return best;
  }

  move(riderId, to) {
    const from = this.memberOf.get(riderId);
    if (from) this.members.get(from)?.delete(riderId);
    this.memberOf.set(riderId, to);
    if (!this.members.has(to)) this.members.set(to, new Set());
    this.members.get(to).add(riderId);
    this.alive.add(to);
    this.joined.delete(to);
  }

  split(sourceId, groupId, riderIds) {
    this.alive.add(sourceId);
    for (const r of riderIds) this.move(r, groupId);
    this.alive.add(groupId);
  }

  merge(groupId, intoId, riderIds) {
    for (const r of riderIds) this.move(r, intoId);
    for (const r of [...(this.members.get(groupId) ?? [])]) this.move(r, intoId);
    if (this.rest === groupId) this.rest = intoId;
    this.alive.delete(groupId);
    this.gaps.delete(groupId);
    this.alive.add(intoId);
    this.joined.delete(intoId);
    this.joined.set(groupId, intoId);
  }
}

/**
 * Grupperne ved vejpunktet, læst i loggens egen rækkefølge. Motoren samler grupper, før der angribes, men stempler
 * samlingen med vejpunktets sted. Læst efter sted ville den flytte angriberne tilbage i gruppen, de kørte fra.
 * Et uheld kan omvendt stå før angrebet i loggen og være sket efter afsættet. Dér gælder uheldets eget sted.
 */
function roadAt(events, km, fieldCount) {
  const road = new Road(fieldCount);
  const movedAt = new Map(), falls = [];
  const move = (e, r, to) => { if (to) road.move(r, to); movedAt.set(r, placeKm(e)); };
  for (const e of events) {
    const p = e?.params ?? {}, grp = p.group_id, into = p.into_group_id;
    if (num(e?.km) == null || e.km > km) continue;
    const riders = [...idsOf(p.rider_ids), ...idsOf([p.rider_id])];
    if (e.type === "outside_time_limit" || (e.type === "incident" && ["abandoned", "time_loss"].includes(p.outcome))) {
      for (const r of riders) { road.forget(r); falls.push([r, placeKm(e), p.cause === "descent_attack"]); }
    } else if (!validId(grp) || isFinaleGroup(grp) || isFinaleGroup(into)) continue;
    else if (e.type === "group_merged" && validId(into) && into !== grp) {
      road.merge(grp, into, riders);
      riders.forEach((r) => move(e, r));
    } else if (GROUP_STARTS.has(e.type) || e.type === "attack_story") riders.forEach((r) => move(e, r, grp));
    else if (e.type === "gap_update" && num(p.gap_seconds) != null) road.gaps.set(grp, p.gap_seconds);
  }
  // Et uheld, som angrebet selv udløste, kommer efter afsættet, også når de to har samme sted.
  for (const [r, at, byAttack] of falls) {
    const moved = movedAt.get(r) ?? -1;
    if (at > moved || (byAttack && at === moved)) road.forget(r);
  }
  return road;
}

// Hvor få angriberne er, og hvor mange gange større gruppen bag er, når antallet kan forklare indhentningen.
const FEW_IN_FRONT = 3;
const FAR_LARGER = 5;

function isFinaleGroup(id) {
  return typeof id === "string" && id.startsWith("finale-");
}

// Under dette antal er en gruppe ikke "feltet" (samme regel som filmens grupper, #7704).
const PELOTON_MIN_SIZE = 10;

function labelOf(road, groupId) {
  if (typeof groupId === "string" && groupId.startsWith("breakaway-")) return "breakaway";
  if (road.largest() === groupId && road.size(groupId) >= PELOTON_MIN_SIZE) return "peloton";
  return "group";
}

/**
 * Gruppen, en linje handler om. Har den intet eget navn i løbet, følger de ryttere med, der sidder i den både efter
 * hændelsernes sted (`members`) og efter loggens egen rækkefølge (`seen`). De to kan være uenige, og så nævnes rytteren ikke.
 */
function groupIn(road, groupId, seen, members = road.members.get(groupId), size = road.size(groupId), id = groupId) {
  const group = labelOf(road, groupId);
  if (group !== "group") return { group };
  const sure = [...(members ?? [])].filter((r) => seen.every((there) => there.groupOf(r) === there.nowIn(id)));
  return { group, ...(sure.length && { group_rider_ids: sure, group_size: size }) };
}

/**
 * Dokumenterede forsøg i v2-loggen. Ældre stigningshændelser har kun
 * den oprindelige betydning på sidste stigning.
 *
 * @param {any[] | null | undefined} events  race_stage_timelines.events
 * `early` læser i stedet de tidlige angreb (`finale_attack` på en nedkørsel): kun hvad der sker efter afsættet,
 * for filmen har allerede en linje om selve angrebet. `start_km` og `start_time` peger på den.
 *
 * @param {{ timelineVersion?: number | null, climbs?: any[] | null, distanceKm?: number | null, onGroups?: (frame: any) => void, early?: boolean }} [opts]
 * @returns {any[]}
 */
export function attackStory8045(events, { timelineVersion = null, climbs = null, distanceKm = null, onGroups, early = false } = {}) {
  if (!Array.isArray(events) || !events.length) return [];
  if (timelineVersion != null && num(timelineVersion) !== 2) return [];
  const start = events.find((e) => e?.type === "stage_start");
  const distance = num(distanceKm) ?? num(start?.params?.distance_km);
  const route = stageClimbs(climbs, distance);
  const last = route.at(-1);
  const finishKm = distance ?? Infinity;
  const onLast = (km) => last && km >= last.foot && km <= last.crest;

  // #8846: kun offentlige handlinger, aldrig et opgaveskift eller en senere gevinst.
  // Sortér på handlingens eget punkt, også når de ligger i samme segment i loggen.
  const ordered = events.filter((e) => {
    const km = placeKm(e);
    return Number.isFinite(km) && km >= 0 && km <= finishKm;
  }).sort((a, b) => placeKm(a) - placeKm(b)
    || (placeTime(a) ?? -1) - (placeTime(b) ?? -1)
    || priority(a) - priority(b));

  function priority(e) {
    if (e.type === "attack_story") return -1;
    if (e.type === "finale_attack") return 0;
    if (e.type === "all_out_cracked") return 1;
    return 2;
  }

  const road = new Road(num(start?.params?.field_count) ?? 0);
  const starts = ordered.filter((e) => e.type === "attack_story" && e.params?.phase === "started");
  const linkedSplits = new Map();
  const state = new Map();
  const outOfRace = new Set();
  const roads = new Map();
  const groupsAt = (km) => {
    if (!roads.has(km)) roads.set(km, roadAt(events, km, num(start?.params?.field_count) ?? 0));
    return roads.get(km);
  };
  /**
   * Grupperne lige før eller lige efter en hændelse, læst to gange: hele loggen til og med den, og uden det, der først sker
   * længere fremme. Motoren kan skrive en samling eller et split, før det sker.
   */
  const groupsBefore = (e, after = 0) => {
    const log = events.slice(0, logNr(e) + after);
    return [log, log.filter((x) => !(placeKm(x) > placeKm(e)))].map((part) => roadAt(part, Infinity, num(start?.params?.field_count) ?? 0));
  };
  const out = [];
  const proven = [];
  const cracks = new Map();
  // Knækket sker på sidste stigning. Det er prisen for et sent angreb, ikke for et langt tidligere.
  const crackCause = early ? "out_of_strength" : "cracked";
  // Motoren kan skrive en samling, før rytteren angriber eller hentes, og stemple den med et sted længere fremme.
  // Stedet er hændelsens eget; hvem der sad hvor, og hvad gruppen hed, følger loggens rækkefølge.
  const logOrder = new Map(events.map((e, i) => [e, i]));
  const logNr = (e) => logOrder.get(e) ?? -1;
  const beforeAttack = (id, e) => state.get(id)?.phase === "racing" && logNr(e) < state.get(id).logNr;
  const renames = events.filter((e) => e?.type === "group_merged" && validId(e.params?.group_id)
    && validId(e.params?.into_group_id) && !isFinaleGroup(e.params.into_group_id));
  // Målets trin: gruppen, en rytter kom fra, og hvor langt nede hans tid står.
  const finale = new Map(events.filter((e) => e?.type === "group_merged" && isFinaleGroup(e.params?.into_group_id))
    .flatMap(({ params: p }) => idsOf(p.rider_ids).map((id) => [id, { from: p.group_id, tier: num(p.into_group_id.split("-").pop()) ?? 0 }])));
  const refNameAt = (s, e) => renames.reduce((name, r) => (
    r.params.group_id === name && logNr(r) > s.logNr && logNr(r) < logNr(e) ? r.params.into_group_id : name), s.ref);
  const emit = (s, phase, km, time, extra = {}) => {
    if (time != null && s.time != null && time < s.time) return;
    if (time != null) s.time = time;
    out.push({
      attack_id: s.attackId,
      phase,
      rider_id: s.id,
      km,
      time,
      climb_name: s.climb?.name ?? null,
      ...(early && { start_km: s.startKm, start_time: s.startTime }),
      ...extra,
    });
  };

  /**
   * Hvad angrebet gav, når loggen beviser det ved vejpunktet lige efter: præcis én gruppe er så langt efter angriberne,
   * som angrebet gav. Har angribernes gruppe ingen egen måling, gælder det kun, når alle de målte er bagved: så fører de.
   */
  const provenLead = (e) => {
    const { group_id: group, gained_seconds: gained } = e.params;
    if (!validId(group) || !((num(gained) ?? 0) > 0.5)) return null;
    const clocks = events.filter((x) => x.type === "gap_update" && x.km === e.km && placeKm(x) === e.km
      && validId(x.params?.group_id) && num(x.params.gap_seconds) != null && placeTime(x) != null);
    const own = clocks.find((x) => x.params.group_id === group);
    if (!own && clocks.some((x) => x.params.gap_seconds <= 0)) return null;
    const ahead = own?.params.gap_seconds ?? 0;
    const behind = clocks.filter((x) => x !== own && Math.abs(x.params.gap_seconds - ahead - gained) < EPS_GAIN);
    if (behind.length !== 1) return null;
    const [ref] = behind, known = placeTime(ref);
    if (known == null) return null;
    const front = known - ref.params.gap_seconds;
    return { km: e.km, group, ref: ref.params.group_id, time: own ? placeTime(own) : round2(front), known, front };
  };

  /** Den beviste afstand, når den ikke allerede er målt ved vejpunktet. */
  function emitProven(km) {
    for (const { lead, riders } of proven.splice(0)) {
      if (lead.km > km) { proven.push({ lead, riders }); continue; }
      if (lead.km < km) continue;
      // Har angrebet allerede sit udfald i mål, siger den samme måling ikke noget nyt.
      if (km === finishKm && out.some((l) => l.attack_id === riders[0].attackId && l.km === km)) continue;
      const there = groupsAt(km);
      for (const s of riders) {
        const now = state.get(s.id);
        if (there.groupOf(s.id) !== lead.group || (now && now.attackId !== s.attackId)) continue;
        if (out.some((l) => l.attack_id === s.attackId && l.rider_id === s.id && l.km === km)) continue;
        const shown = shownGap(lead.time, lead.known, lead.front);
        emit(now ?? s, "checkpoint", km, lead.time, { gap_seconds: shown, trend: null, ...groupIn(there, lead.ref, [there]), known_time: lead.known });
        if (now && now.ref === lead.ref) now.lastGap = shown;
      }
    }
  }

  /** Et tidligt angreb: kun når alle kom fra samme gruppe, og der stadig sidder nogen i den at måle mod. */
  function beginEarly(e, ids) {
    const group = e.params.group_id;
    const from = new Set(ids.map((id) => road.groupOf(id)));
    const [ref] = from;
    if (validId(group)) road.split(road.rest, group, ids);
    const attack = { startKm: placeKm(e), startTime: placeTime(e), attackId: `${group}:${placeKm(e)}`, startGroup: group, time: placeTime(e), climb: null };
    const lead = provenLead(e);
    if (lead) proven.push({ lead, riders: ids.map((id) => ({ id, ...attack })) });
    if (from.size !== 1 || !ref || !validId(group) || ref === group || road.size(ref) < 1) return;
    for (const id of ids) {
      state.set(id, {
        id, ...attack, ref, refSize: road.size(ref), logNr: logNr(e),
        phase: "racing", away: true, lastGap: null, cracked: false, namedRef: true,
      });
    }
  }

  function begin(e, ids, source) {
    // Et sent angreb har sit eget forløb og afslutter det tidlige.
    if (early) { for (const id of ids) state.delete(id); return; }
    const linked = linkedSplits.get(e);
    const km = placeKm(e);
    const climb = route.find((c) => km >= c.foot && km <= c.crest);
    const explicit = e.type === "attack_story" || e.params.kind === "late_attack";
    for (const id of ids) {
      if (outOfRace.has(id)) continue;
      const current = state.get(id);
      if (current && current.startKm === km && current.startTime === placeTime(e)) continue;
      // En ny gruppe uden kilde siger ikke, hvem rytteren angreb fra.
      const ref = source ?? (explicit || validId(e.params.group_id) ? null : road.groupOf(id));
      const s = {
        id, climb, ref, refSize: road.size(ref), startKm: km, startTime: placeTime(e), logNr: logNr(e),
        attackId: e.params.attack_id ?? linked?.attack_id ?? `${id}:${km}:${out.length}`,
        startGroup: e.params.group_id, recordedId: e.params.attack_id,
        phase: "racing", away: false, lastGap: null, cracked: false,
        // En oplyst reference erstattes ikke af et gæt ud fra gruppestørrelsen.
        namedRef: Boolean(source),
      };
      state.set(id, s);
      emit(s, "started", km, s.startTime);
      if (explicit) {
        // Et nyt forsøg arver ikke det forriges medlemskab.
        const group = validId(e.params.group_id) ? e.params.group_id : linked?.group_id;
        if (ref && validId(group)) road.move(id, group);
        else if (!ref || road.groupOf(id) !== ref) road.forget(id);
        if (linked && linked.group_id === group && linked.source_group_id === ref && ref !== group) {
          if (!validId(e.params.group_id)) s.untimedMoveKm = km;
          if ((num(linked.gap_seconds) ?? 0) < 0) s.away = true;
        }
      }
    }
  }

  function afterStart(s, km, time) {
    return km > s.startKm || (km === s.startKm && s.startTime != null && time != null && time > s.startTime);
  }

  function away(s, e) {
    if (s.away || s.phase !== "racing") return;
    s.away = true;
    // Ét fysisk afsæt giver én linje. Et senere split har sit eget sted.
    if (afterStart(s, placeKm(e), placeTime(e))) emit(s, "away", placeKm(e), placeTime(e), groupIn(road, s.ref, groupsBefore(e, 1)));
  }

  function onSplit(e) {
    const { source_group_id: src, group_id: grp, cause } = e.params ?? {};
    const riders = idsOf(e.params?.rider_ids).filter((id) => {
      // Splittet, der skabte gruppen, han angreb fra, kan ikke sætte ham tilbage i den.
      if (state.get(id)?.ref === grp && beforeAttack(id, e)) return false;
      const start = startForUntimedSplit8045(e, id, starts);
      if (!start) return true;
      linkedSplits.set(start, e.params);
      return false;
    });
    if (!riders.length) return;
    const gap = num(e.params?.gap_seconds);
    const moved = new Set(riders);
    // climbSelection (#7640) brugte også climb_deficit om et ryk FREM.
    // Et split bagud eller en rytter, der blot blev i front, beviser intet forsøg.
    const forward = gap != null && gap < 0;
    const legacy = onLast(placeKm(e));
    if ((cause === "attack" && (gap == null || gap <= 0)) || (legacy && forward && cause === "climb_deficit")) {
      begin(e, riders.filter((id) => {
        const s = state.get(id);
        // Et tidligt angreb er ikke et sent: her gælder de sene regler, som om han ikke havde angrebet før.
        if (early || s?.phase !== "racing") {
          if (!early && s && validId(s.recordedId) && s.recordedId === e.params.attack_id) return false;
          return legacy || (cause === "attack" && validId(grp) && validId(src) && src !== grp && placeTime(e) != null);
        }
        // Split fra afsætsgruppen kan være virkningen af forsøget. Et
        // nyt angreb fra den gruppe, han nu er i, har sin egen reference.
        return cause === "attack" && forward && validId(grp) && validId(src) && src !== grp
          && s.ref && src !== s.ref && road.groupOf(id) === src;
      }), validId(src) ? src : null);
    }
    if (!validId(src) || !validId(grp) || src === grp) return;
    // I #8812 kan knækket og tabet af kontakt være dokumenteret sammen,
    // selv om forsøget mangler. Den neutrale tekst omtaler ikke et angreb.
    if (gap != null && gap > 0) {
      for (const id of riders) {
        const crack = cracks.get(id);
        if (!crack || state.get(id)?.phase === "racing" || outOfRace.has(id) || placeKm(crack) !== placeKm(e) || placeTime(crack) !== placeTime(e)) continue;
        emit({ id, attackId: null }, "dropped", placeKm(e), placeTime(e), {
          cause: "out_of_strength", ...groupIn(road, src, groupsBefore(e, 1)),
        });
      }
    }
    // Uden ur kender vi først medlemskabet på den anden side af punktet.
    const untimedKm = placeTime(e) == null ? placeKm(e) : null;
    for (const id of moved) {
      const s = state.get(id);
      if (s?.phase !== "racing") continue;
      const linked = validId(s.recordedId) && validId(e.params.attack_id)
        ? s.recordedId === e.params.attack_id : s.startGroup === grp;
      if (!s.ref && cause === "attack" && forward && linked) {
        s.ref = src;
        s.namedRef = true;
      }
      if (road.groupOf(id) !== grp || untimedKm == null) s.untimedMoveKm = untimedKm;
    }
    road.split(src, grp, riders);
    for (const s of state.values()) {
      if (s.phase !== "racing" || s.ref !== src) continue;
      const follow = !s.namedRef && s.refSize > 0 && moved.size * 2 > s.refSize;
      if (moved.has(s.id)) {
        if (forward) away(s, e);
        if (gap != null && gap > 0) {
          const reason = s.cracked ? crackCause : cause === "wprime_depleted" ? "out_of_strength" : "outpaced";
          emit(s, "dropped", placeKm(e), placeTime(e), { cause: reason, ...groupIn(road, src, groupsBefore(e, 1)) });
          s.phase = "done";
        }
      } else if (follow && !forward) {
        s.ref = grp;
        s.untimedRefKm = untimedKm;
        s.lastGap = null;
        // Splittets tid tilhører de flyttede ryttere, ikke dem der blev tilbage.
        if (road.groupOf(s.id) === src && gap != null && gap > 0 && !s.away) {
          s.away = true;
          if (placeKm(e) > s.startKm) emit(s, "away", placeKm(e), null, groupIn(road, grp, groupsBefore(e, 1)));
        }
      }
    }
  }

  /**
   * Uden for stigningerne kører en stor gruppe hurtigere end nogle få ryttere. Antallet i angriberens gruppe, når
   * det kan forklare indhentningen: de var få, og gruppen, der hentede dem, var langt større. På en stigning afgør
   * kræfterne det, og det kan de også på selve målstregen, så dér siger linjen ingen grund.
   */
  function outnumbered(km, front, behind) {
    const climbing = route.some((c) => km > c.foot && km <= c.crest);
    return !climbing && km < finishKm && front >= 1 && front <= FEW_IN_FRONT
      && behind >= PELOTON_MIN_SIZE && behind >= front * FAR_LARGER ? front : null;
  }

  /** Loggen samler grupperne på stregen, før den giver dem tider. Han er kun hentet dér, hvis de fleste fra gruppen fik samme tid. */
  function sharedFinish(id) {
    const own = finale.get(id);
    if (!own) return true;
    const others = [...finale].filter(([r, f]) => r !== id && f.from === own.from).map(([, f]) => f.tier);
    return others.filter((tier) => tier === own.tier).length * 2 > others.length;
  }

  /** Står rytterens egen vej til gruppen længere fremme i loggen? Så er to samlinger stemplet i omvendt rækkefølge. */
  function ownMergeAhead(id, e) {
    const reach = new Set([e.params.group_id]), after = new Set([e.params.into_group_id]);
    for (const x of ordered.slice(ordered.indexOf(e) + 1)) {
      const { group_id: grp, into_group_id: to, rider_ids: riders, rider_id: one } = x.params ?? {};
      if (one !== id && !idsOf(riders).includes(id)) continue;
      if (GROUP_STARTS.has(x.type) || x.type === "attack_story") return false;
      if (x.type !== "group_merged") continue;
      if (reach.has(to) || reach.has(road.nowIn(to))) {
        if (grp === road.groupOf(id)) return true;
        reach.add(grp);
      } else if (after.has(grp)) after.add(to);
      else return false;
    }
    return false;
  }

  /**
   * En samling nævner dem, der sad i gruppen, som forsvandt. Nævner den en angriber, vi har et andet sted, er det
   * beviset for, at han sad der. Var det gruppen, han angreb fra, er stedet for kontakten ukendt, og forsøget slutter.
   * Svaret er de ryttere, hvis skift kun samlingen beviser. Loggen siger ikke, om de kom forfra eller bagfra.
   */
  function proveMembers(e) {
    const { group_id: from, rider_ids: riders } = e.params;
    const proven = new Set();
    for (const id of idsOf(riders)) {
      const s = state.get(id), mine = road.groupOf(id);
      if (s?.phase !== "racing" || !mine || mine === from || beforeAttack(id, e) || ownMergeAhead(id, e)) continue;
      road.move(id, from);
      proven.add(id);
      if (s.ref === from) s.phase = "done";
    }
    return proven;
  }

  /** Skriver loggen selv, at rytterens gruppe blev hentet på stedet? En samling alene kan også være to grupper foran feltet. */
  function caughtInLog(groupId, id, km) {
    return ordered.some((x) => x.type === "breakaway_caught" && x.params?.group_id === groupId && idsOf(x.params.rider_ids).includes(id) && Math.abs(placeKm(x) - km) < EPS_KM);
  }

  function onMerge(e) {
    const { group_id: from, into_group_id: named, rider_ids: riders } = e.params ?? {};
    if (!validId(from) || !validId(named) || from === named) return;
    if (isFinaleGroup(named)) {
      proveMembers(e);
      // Finalens fordeling i mål flytter rytterne, men er ingen indhentning.
      for (const r of idsOf(riders)) {
        const s = state.get(r);
        if (s && road.groupOf(r) !== named) s.untimedMoveKm = placeTime(e) == null ? placeKm(e) : null;
        road.move(r, named);
      }
      return;
    }
    // Loggen står efter sted, så to samlinger kan stå omvendt: gruppen, de når, kan allerede være kørt op i en anden.
    const now = road.nowIn(named);
    const into = now === from ? named : now;
    const proven = proveMembers(e);
    // Er rytterens egen samling stemplet senere, er han først med, når den kommer.
    const elsewhere = (id) => state.get(id)?.phase === "racing" && road.groupOf(id) !== from;
    const mineBefore = new Map([...state.values()].map((s) => [s.id, road.groupOf(s.id)]));
    const refAtContact = new Map([...state.values()].map((s) => [s.id, refNameAt(s, e)]));
    const sizeBefore = new Map([[from, road.size(from)], [into, road.size(into)]]);
    const before = groupsBefore(e);
    const membersBefore = new Map([from, into].map((g) => [g, new Set(road.members.get(g))]));
    // Nævner samlingen en, hvis vej til gruppen mangler i loggen, kan han have siddet foran. Så er antallet ikke sikkert.
    const unknown = idsOf(riders).some((id) => {
      const g = road.groupOf(id);
      return !outOfRace.has(id) && (g === null || (g !== from && g !== into && !ownMergeAhead(id, e)));
    });
    road.merge(from, into, idsOf(riders).filter((id) => !beforeAttack(id, e) && !elsewhere(id)));
    for (const s of state.values()) {
      const refBefore = refAtContact.get(s.id), wasApart = mineBefore.get(s.id) !== s.ref;
      if (s.ref === from) {
        s.ref = into;
        s.untimedRefKm = placeTime(e) == null ? placeKm(e) : null;
        s.lastGap = null;
      }
      if (s.phase === "done") continue;
      const mine = mineBefore.get(s.id);
      if (mine !== road.groupOf(s.id)) s.untimedMoveKm = placeTime(e) == null ? placeKm(e) : null;
      // De to grupper er nu én. Linjen nævner kun dem, der sad i den anden.
      const other = mine === from ? into : mine === into ? from : null;
      const contact = { ...groupIn(road, into, before, membersBefore.get(other) ?? new Set(), sizeBefore.get(other), other), from_group_id: from, into_group_id: named };
      const together = wasApart && road.groupOf(s.id) === s.ref;
      if ((mine === from && into === refBefore) || (mine === into && from === refBefore) || together) {
        const atFinish = placeKm(e) === finishKm;
        if (s.away && afterStart(s, placeKm(e), placeTime(e)) && (!atFinish || sharedFinish(s.id))) {
          emit(s, "caught", placeKm(e), placeTime(e), { ...contact, ...(atFinish && { at: "finish" }), outnumbered: unknown ? null : outnumbered(placeKm(e), sizeBefore.get(mine), sizeBefore.get(mine === from ? into : from)) });
        }
        s.phase = "done";
      } else if (mine === from && !proven.has(s.id) && s.away && s.phase === "racing" && into.startsWith("breakaway-") && placeKm(e) < finishKm) {
        emit(s, "bridged", placeKm(e), placeTime(e), contact);
      } else if (mine === from && !proven.has(s.id) && s.away && s.phase === "racing" && placeKm(e) < finishKm && afterStart(s, placeKm(e), placeTime(e))
        && (into === road.rest ? refBefore?.startsWith("breakaway-") : refBefore === road.rest && caughtInLog(from, s.id, placeKm(e)))) {
        // Han angreb fra udbruddet, og feltet henter ham først, eller han angreb fra feltet, og en anden gruppe gør det.
        // Forsøget slutter her, ikke når resten også er samlet. Kom han fra en gruppe bag feltet, er han kørt op til det og ikke hentet.
        emit(s, "caught", placeKm(e), placeTime(e), { ...contact, outnumbered: unknown ? null : outnumbered(placeKm(e), sizeBefore.get(from), sizeBefore.get(into)) });
        s.phase = "done";
      }
    }
  }

  function onEvent(e) {
    const p = e.params ?? {};
    const id = p.rider_id;
    if (e.type === "breakaway_formed" && validId(p.group_id)) {
      road.split(road.rest, p.group_id, idsOf(p.rider_ids));
    } else if (e.type === "breakaway_dropped" && validId(p.group_id)) {
      for (const rider of idsOf(p.rider_ids)) {
        if (outOfRace.has(rider) || road.groupOf(rider) === p.group_id) continue;
        road.move(rider, p.group_id);
        const s = state.get(rider);
        if (s) s.untimedMoveKm = placeTime(e) == null ? placeKm(e) : null;
      }
    } else if (e.type === "peloton_splits") onSplit(e);
    else if (e.type === "group_merged") onMerge(e);
    else if (early && e.type === "finale_attack" && p.direction === "descent") {
      const ids = [...new Set([...idsOf(p.rider_ids), ...idsOf([id])])].filter((r) => !outOfRace.has(r));
      for (const r of ids) state.delete(r);
      if (ids.length) beginEarly(e, ids);
    } else if (e.type === "finale_attack" && p.direction !== "descent" && (p.kind == null || p.kind === "late_attack")) {
      const ids = [...new Set([...idsOf(p.rider_ids), ...idsOf([id])])];
      const src = validId(p.source_group_id) ? p.source_group_id : null;
      if (onLast(placeKm(e)) || (p.kind === "late_attack" && placeKm(e) > 0)) begin(e, ids, src);
      if (src && validId(p.group_id) && src !== p.group_id) {
        for (const rider of ids) {
          if (outOfRace.has(rider)) continue;
          road.move(rider, p.group_id);
          const s = state.get(rider);
          if (s && s.ref !== p.group_id && (num(p.gained_seconds) ?? 0) > 0) away(s, e);
        }
      }
    } else if (e.type === "attack_story" && p.phase === "started" && validId(id)) {
      const linked = linkedSplits.get(e);
      const source = validId(p.reference_group_id) ? p.reference_group_id : linked?.source_group_id;
      begin(e, [id], validId(source) ? source : null);
    } else if (e.type === "all_out_cracked" && validId(id) && onLast(placeKm(e))) {
      cracks.set(id, e);
      if (state.has(id)) state.get(id).cracked = true;
    } else if (e.type === "outside_time_limit" || (e.type === "incident" && p.outcome === "abandoned")) {
      for (const rider of [...idsOf([id]), ...idsOf(p.rider_ids)]) {
        state.delete(rider);
        road.forget(rider);
        outOfRace.add(rider);
      }
    } else if (e.type === "incident" && p.outcome === "time_loss") {
      for (const rider of [...idsOf([id]), ...idsOf(p.rider_ids)]) {
        state.delete(rider);
        road.forget(rider);
      }
    }
  }

  // Kun ryttere i gruppen ved passagen får dens ur. En senere samling på
  // samme km må hverken slette en måling eller flytte uret til en ny rytter.
  function onBoundary(km, passageTime, bucket, passage) {
    if (passageTime == null) return;
    const { pairs } = passage;
    const times = new Map();
    const gaps = new Map();
    const personal = new Map();
    for (const e of bucket) {
      const p = e.params ?? {};
      if (e.type === "gap_update" && validId(p.group_id)) {
        times.set(p.group_id, placeTime(e));
        passage.clocked.add(p.group_id);
        gaps.set(p.group_id, num(p.gap_seconds));
        const gap = gaps.get(p.group_id);
        if (gap != null && gap >= 0) {
          road.gaps.set(p.group_id, gap);
          passage.front ??= passageTime - gap;
        }
      }
      if (e.type === "all_out_gain" && validId(p.rider_id)) personal.set(p.rider_id, placeTime(e));
      if (e.type === "finish" && Array.isArray(p.top)) {
        const first = p.top.find((r) => r?.rank === 1);
        if (first) personal.set(first.rider_id, placeTime(e));
      }
    }
    for (const s of state.values()) {
      if (s.phase !== "racing" || s.untimedRefKm === km) continue;
      const at = km === finishKm ? "finish" : "top";
      const top = at === "finish" || km === s.climb?.crest;
      // Kun et brugbart ur må optage pladsen som første passage.
      if (!afterStart(s, km, passageTime) || (s.time != null && passageTime < s.time)) continue;
      // Restfeltet er kun en standardplacering. Dets ur kan ikke måle et
      // forspring til en anden gruppe uden et dokumenteret medlemskab.
      const mine = road.groupOf(s.id);
      if (!mine || !s.ref || (s.ref !== road.rest && !road.memberOf.has(s.id))) continue;
      if (mine === s.ref) {
        // Et gruppeur alene placerer ikke rytteren på stregen.
        const time = personal.get(s.id);
        if (top && !s.away && time != null && time === times.get(mine)) {
          emit(s, "level", km, time, { at, ...groupIn(road, mine, [groupsAt(km)]) });
          s.phase = "done";
        }
        pairs.delete(s);
        continue;
      }
      let pair = pairs.get(s);
      if (!pair || pair.mine !== mine || pair.ref !== s.ref) {
        // Får gruppen, han angreb fra, et nyt navn i mål bagefter, er hans egen måltid den samme.
        const own = pair?.mine === mine && !pair.measured ? { tA: pair.tA, mineGap: pair.mineGap } : null;
        pair = { mine, ref: s.ref, ...own };
        pairs.set(s, pair);
      }
      if (pair.measured) continue;
      // Et usikkert gruppeskift ændrer ikke rytterens eget målstempel.
      // Vinderens egen måltid tæller kun, når loggen også har hans gruppe i mål. Ellers kan han være samlet undervejs.
      const own = km !== finishKm || isFinaleGroup(mine) || passage.clocked.has(mine) ? personal.get(s.id) : null;
      if (pair.tA == null || own != null) {
        pair.tA = own ?? (s.untimedMoveKm === km ? null : times.get(mine));
        pair.mineGap = s.untimedMoveKm !== km && pair.tA === times.get(mine) ? gaps.get(mine) : null;
      }
      if (pair.tR == null) {
        pair.tR = times.get(s.ref);
        pair.refGap = gaps.get(s.ref);
      }
      const { tA, tR } = pair;
      if (tA == null || tR == null) continue;
      if (s.time != null && Math.min(tA, tR) < s.time) continue;
      pair.measured = true;
      const there = groupsAt(km);
      const group = groupIn(early ? there : road, s.ref, [there]);
      const gap = tR - tA;
      // Forskellen mellem to grupper siger ikke, hvem der fører løbet.
      // Gruppelinjen kræver også begge gruppers afstand til fronten.
      s.measured = pair.mineGap >= 0 && pair.mineGap != null && pair.refGap >= 0 && pair.refGap != null
        && Math.round(pair.refGap - pair.mineGap) === Math.round(gap) ? pair : null;
      if (gap > 0.5) {
        s.away = true;
        const shown = shownGap(tA, tR, passage.front);
        if (top) {
          emit(s, "held", km, tA, { at, gap_seconds: shown, ...group, known_time: tR });
          if (at === "finish") s.phase = "done";
        } else {
          const trend = s.lastGap == null ? null : shown > s.lastGap ? "growing" : shown < s.lastGap ? "shrinking" : "steady";
          emit(s, "checkpoint", km, tA, { gap_seconds: shown, trend, ...group, known_time: tR });
        }
        s.lastGap = shown;
      } else if (gap < -0.5) {
        // Samles grupperne senere, er den nu bagvedliggende rytter ikke blevet hentet.
        s.away = false;
        s.lastGap = null;
        if (!top) continue;
        emit(s, "dropped", km, tA, { cause: s.cracked ? crackCause : "outpaced", ...group });
        s.phase = "done";
      }
    }
  }

  // Også ved et sent angreb kan filmen vise en senere samling. Gem ændringer
  // på deres eget tidspunkt, så spoling også virker inden for et vejpunkt.
  let previous = [];
  function recordGroups(km, time) {
    if (!onGroups) return;
    const riders = [];
    for (const s of state.values()) {
      if (!s.namedRef || s.phase === "done") continue;
      const mine = road.groupOf(s.id);
      if (!mine || mine === s.ref) continue;
      if (s.measured?.mine !== mine || s.measured?.ref !== s.ref) s.measured = null;
      riders.push({ id: s.id, mine, ref: s.ref, mineGap: s.measured?.mineGap, refGap: s.measured?.refGap });
    }
    if (riders.length === previous.length && riders.every((r, i) => {
      const p = previous[i];
      return r.id === p.id && r.mine === p.mine && r.ref === p.ref && r.mineGap === p.mineGap && r.refGap === p.refGap;
    })) return;
    onGroups({ km, time, riders });
    previous = riders;
  }

  for (let i = 0; i < ordered.length;) {
    const km = placeKm(ordered[i]);
    const passage = { front: null, pairs: new Map(), clocked: new Set() };
    while (i < ordered.length && placeKm(ordered[i]) === km) {
      const first = i;
      const time = placeTime(ordered[i]);
      // Samtidige gruppeskift hører til passagen. Senere skift må vente.
      while (i < ordered.length && placeKm(ordered[i]) === km && placeTime(ordered[i]) === time) {
        onEvent(ordered[i++]);
      }
      if (state.size) onBoundary(km, time, ordered.slice(first, i), passage);
      recordGroups(km, time);
    }
    if (proven.length) emitProven(km);
  }
  return out.sort(chronology);
}

const PHASE_ORDER = ["started", "away", "gained", "checkpoint", "bridged", "failed", "caught", "cracked", "dropped", "partly", "held", "level"];

function chronology(a, b) {
  // Bliver flere udfald kendt samtidig (gruppen når målet), står de efter rytternes egne tider.
  return a.km - b.km || (a.known_time ?? a.time ?? -1) - (b.known_time ?? b.time ?? -1)
    || (a.time ?? -1) - (b.time ?? -1)
    || PHASE_ORDER.indexOf(a.phase) - PHASE_ORDER.indexOf(b.phase);
}

// Hændelserne, der flytter ryttere til en ny gruppe.
const GROUP_STARTS = new Set(["breakaway_formed", "breakaway_dropped", "peloton_splits", "finale_attack"]);

/**
 * Rytterne, hvis `all_out_gain` også er vundet tid på andre. Motoren skriver hændelsen, når ordren gjorde
 * tabet mindre end ellers, også om en rytter, der selv blev sat. Vundet er den kun, når han blev i sin gruppe
 * op ad stigningen, nogen fra den stadig er bagved på toppen, og ingen fra den kom foran ham. Gevinsten hører til
 * den ene stigning.
 *
 * @param {any[] | null | undefined} events  race_stage_timelines.events
 * @param {{ timelineVersion?: number | null, climbs?: any[] | null, distanceKm?: number | null }} [opts]
 * @returns {Array<{ rider_id: string, foot_km: number, top_km: number, crest_km: number }>}
 */
export function provenClimbGains8045(events, { timelineVersion = null, climbs = null, distanceKm = null } = {}) {
  if (!Array.isArray(events) || (timelineVersion != null && num(timelineVersion) !== 2)) return [];
  const start = events.find((e) => e?.type === "stage_start");
  const route = stageClimbs(climbs, num(distanceKm) ?? num(start?.params?.distance_km));
  const proven = [];
  for (const gain of events) {
    const id = gain?.type === "all_out_gain" ? gain.params?.rider_id : null;
    const top = placeKm(gain);
    const climb = validId(id) && climbTo(route, top);
    if (!climb) continue;
    const { behind, beaten } = climbResult(events, id, climb.foot, top, num(start?.params?.field_count) ?? 0);
    if (behind && !beaten) proven.push({ rider_id: id, foot_km: climb.foot, top_km: top, crest_km: climb.crest });
  }
  return proven;
}

/** Stigningen, som stedet ligger på. */
function climbTo(route, km) {
  return route.find((c) => km > c.foot && km <= c.crest + EPS_KM);
}

/**
 * Hvordan det gik rytteren mod hans egen gruppe fra `fromKm` til `top`: `behind`, når nogen derfra er bag ham,
 * `beaten`, når han selv blev sat, eller nogen kørte fra ham, og `size` for gruppen, han sidder i på toppen.
 * `mostly`, når han aldrig blev sat og kørte fra flere, end der kørte fra ham. `off` er stedet og tiden, hvor han blev sat.
 */
function climbResult(events, id, fromKm, top, fieldCount) {
  const road = new Road(fieldCount);
  const joinedAt = new Map(); // rytter -> stedet, hvor han sidst kørte op til en gruppe
  const tierOf = new Map(); // i mål deler loggen gruppen i trin: vinderens tid, næste tid og så videre
  const dropped = new Set();
  const ahead = new Set(); // dem, der kørte fra ham
  /** @type {{ km: number, time: number | null } | null} */
  let off = null; // han blev selv sat
  // Medlemskabet følger loggens rækkefølge; stedet er hændelsens eget. Loggen kan skrive en samling
  // før et split, der skete tidligere på vejen, så begge skal have siddet i gruppen på splittets sted.
  for (const e of events) {
    const { group_id: grp, into_group_id: into, source_group_id: src } = e?.params ?? {};
    const at = placeKm(e);
    if (!validId(grp) || isFinaleGroup(grp) || at > top + EPS_KM) continue;
    const riders = [...idsOf(e.params.rider_ids), ...(validId(e.params.rider_id) ? [e.params.rider_id] : [])];
    if (e.type === "group_merged" && isFinaleGroup(into)) {
      for (const r of riders) tierOf.set(r, into === "finale-winner-0" ? 0 : num(Number(into.split("-").pop())) ?? Infinity);
    } else if (e.type === "group_merged" && validId(into)) {
      for (const r of road.groupOf(id) === grp ? [...riders, id] : riders) joinedAt.set(r, at);
      road.merge(grp, into, riders);
    }
    if (!GROUP_STARTS.has(e.type) || !riders.length) continue;
    if (at >= fromKm) {
      const together = (r) => src === road.groupOf(id) && Math.max(joinedAt.get(id) ?? 0, joinedAt.get(r) ?? 0) <= at;
      if (riders.includes(id)) off ??= { km: at, time: placeTime(e) };
      else if (validId(src) && riders.some(together)) {
        if ((num(e.params.gap_seconds) ?? 0) > 0) riders.filter(together).forEach((r) => dropped.add(r));
        else riders.filter(together).forEach((r) => ahead.add(r));
      }
    }
    for (const r of riders) road.move(r, grp);
  }
  const own = road.groupOf(id);
  const tier = (r) => tierOf.get(r) ?? Infinity;
  const sameGroup = [...tierOf.keys()].filter((r) => r !== id && road.groupOf(r) === own);
  sameGroup.filter((r) => tier(r) < tier(id)).forEach((r) => ahead.add(r));
  const behind = new Set([...sameGroup.filter((r) => tier(r) > tier(id)),
    ...[...dropped].filter((r) => road.groupOf(r) !== own && (tier(r) === Infinity || tier(r) > tier(id)))]);
  return { behind: behind.size > 0, beaten: off !== null || ahead.size > 0, mostly: off === null && behind.size > ahead.size, size: road.size(own), off };
}

/**
 * Angreb på stigningen, der aldrig gav et hul (ejeren 28/12: "prøver at angribe, men kommer ikke fri").
 * Motorens hændelse på stigningen viser, at rytteren kørte alt ud, og opgaven, at det var et angreb. Linjen kommer
 * kun, når loggen også viser, at han havde en gruppe at komme fri af og ikke gjorde det. Er han kommet fri, alene i
 * forvejen eller kørt fra det meste af gruppen, har han en anden historie. Linjen står dér, hvor loggen viser udfaldet:
 * hvor han blev sat, ellers på toppen. Ved foden ville den røbe, hvordan det går.
 *
 * @param {any[] | null | undefined} events  race_stage_timelines.events
 * @param {{ timelineVersion?: number | null, climbs?: any[] | null, distanceKm?: number | null }} [opts]
 * @returns {any[]}
 */
export function failedClimbAttacks8045(events, opts = {}) {
  const out = [];
  for (const { e, id, top, climb, km, fieldCount } of climbTries(events, opts)) {
    if (km == null) continue;
    const before = roadAt(events, km, fieldCount);
    if (before.size(before.groupOf(id)) < 2) continue;
    const { mostly, beaten, size, off } = climbResult(events, id, km, top, fieldCount);
    if (mostly || (!beaten && e.type === "all_out_gain" && size < 2)) continue;
    out.push({ rider_id: id, phase: "failed", km: off?.km ?? top, top_km: top, time: off ? off.time : placeTime(e), climb_name: climb.name });
  }
  return out;
}

/** Rytterne, der ifølge loggen kørte alt ud på en stigning. `km` er stedet, hvor angrebet begyndte: null, når det ikke var et angreb, eller angrebets forløb allerede fortæller det. `ridden` er stedet, hvor han begyndte at køre fra andre: foden, når opgaven er ukendt. */
function climbTries(events, opts) {
  const { timelineVersion = null, climbs = null, distanceKm = null } = opts;
  if (!Array.isArray(events) || (timelineVersion != null && num(timelineVersion) !== 2)) return [];
  const tries = events.filter((e) => e?.type === "all_out_gain" || e?.type === "all_out_cracked");
  if (!tries.length) return [];
  const start = events.find((e) => e?.type === "stage_start");
  const fieldCount = num(start?.params?.field_count) ?? 0;
  const route = stageClimbs(climbs, num(distanceKm) ?? num(start?.params?.distance_km));
  const story = attackStory8045(events, opts);
  return tries.flatMap((e) => {
    const id = e.params?.rider_id;
    const top = placeKm(e);
    const climb = validId(id) && climbTo(route, top);
    if (!climb) return [];
    // Et skift på samme sted som hændelsen hører til det næste led, og et skift, der kun gælder finalen, ændrer ikke stigningen.
    const task = events.findLast((x) => x?.type === "stage_plan_leg" && x.params?.rider_id === id && x.params.at_finish !== true && placeKm(x) < top);
    const from = task?.params.task === "attack" ? Math.max(climb.foot, placeKm(task)) : null;
    const his = story.filter((x) => x.rider_id === id);
    const told = his.filter((x) => x.km >= (from ?? climb.foot) - EPS_KM && x.km <= climb.crest + EPS_KM);
    // Efter toppen, til han eventuelt angriber igen: dér kan angrebet stadig ende.
    const rest = his.slice(told.length ? his.indexOf(told.at(-1)) + 1 : his.length), again = rest.findIndex((x) => x.phase === "started");
    const shown = told.some((x) => x.phase === "started");
    return [{ e, id, top, climb, km: shown ? null : from, ridden: shown ? null : from ?? climb.foot, told, later: again < 0 ? rest : rest.slice(0, again), fieldCount }];
  });
}

/**
 * Udfaldet på stigningen, når angrebets forløb ikke har det: rytteren kørte fra de fleste i sin gruppe, men ikke fra
 * alle, eller han knækkede. Knækket siger kun, at han blev sat, når loggen også viser det (`cause`).
 *
 * @param {any[] | null | undefined} events  race_stage_timelines.events
 * @param {{ timelineVersion?: number | null, climbs?: any[] | null, distanceKm?: number | null }} [opts]
 * @returns {any[]}
 */
export function climbAttackOutcomes8045(events, opts = {}) {
  const out = [];
  for (const { e, id, top, climb, ridden, told, fieldCount } of climbTries(events, opts)) {
    const entry = { rider_id: id, km: top, time: placeTime(e), climb_name: climb.name };
    if (e.type === "all_out_cracked") {
      if (told.some((x) => x.phase === "dropped" && x.cause !== "outpaced")) continue;
      const off = (events ?? []).some((x) => (x?.type === "peloton_splits" || x?.type === "breakaway_dropped") && idsOf(x.params?.rider_ids).includes(id)
        && (num(x.params.gap_seconds) ?? 0) > 0 && placeKm(x) >= top - EPS_KM && placeKm(x) <= climb.crest + EPS_KM);
      out.push({ ...entry, phase: "cracked", cause: off ? "dropped" : null });
    } else if (ridden != null) {
      // Hvem han kørte fra, står i loggen for alle. Det kræver ikke hans opgave.
      const { mostly, beaten } = climbResult(events, id, ridden, top, fieldCount);
      if (mostly && beaten) out.push({ ...entry, phase: "partly" });
    }
  }
  return out;
}

/**
 * Hvordan hvert angreb på en stigning endte, som filmen fortæller det. Taktik og Hvorfor? læser samme liste, så de aldrig
 * siger noget andet. `result`: `held`, `partly`, `failed`, `caught`, `dropped`, `cracked` (knækkede, men loggen viser
 * ikke, at han blev sat) eller `unknown` (loggen viser ikke, hvordan det endte, så filmen tier om det; `start_km` siger, om angrebet selv er vist).
 * `top_km` er hændelsens præcise sted og `log_km` vejstykkets ende, som loggen også skriver den ved.
 * `start_km` er stedet, hvor filmen viser, at han angreb, og `tried`, når den dér siger, at han prøvede uden at komme fri (først når udfaldet er kendt).
 *
 * @param {any[] | null | undefined} events  race_stage_timelines.events
 * @param {{ timelineVersion?: number | null, climbs?: any[] | null, distanceKm?: number | null }} [opts]
 * @returns {any[]}
 */
export function climbAttackFacts8045(events, opts = {}) {
  const same = (id, top) => (x) => x.rider_id === id && (x.top_km ?? x.km) === top;
  const failed = failedClimbAttacks8045(events, opts), ends = climbAttackOutcomes8045(events, opts), gains = provenClimbGains8045(events, opts);
  return climbTries(events, opts).map(({ e, id, top, climb, km, told, later, fieldCount }) => {
    const miss = failed.find(same(id, top)), end = ends.find(same(id, top));
    const ending = (x) => x.phase === "caught" || x.phase === "dropped" || x.phase === "held" || x.phase === "level";
    let last = told.findLast(ending);
    let result = "unknown";
    if (e.type === "all_out_cracked") result = end?.cause === "dropped" || last?.phase === "dropped" ? "dropped" : "cracked";
    else if (last?.phase === "caught") result = "caught";
    else if (miss) result = "failed";
    else if (end?.phase === "partly") result = "partly";
    else if (last?.phase === "held" || gains.some(same(id, top))) result = "held";
    // Så loggen ikke udfaldet på stigningen, gælder det, filmen fortæller bagefter: hentet, eller aldrig hentet.
    if (result === "unknown" && !last) {
      last = later.find(ending);
      if (last?.phase === "caught" || last?.phase === "held") result = last.phase;
    }
    let start = told.find((x) => x.phase === "started")?.km ?? miss?.km ?? null;
    // Opgaven og udfaldet viser angrebet, også når motoren ikke skrev selve rykket. Uden en gruppe var der ingen at angribe.
    const fromTask = start == null && km != null && result !== "unknown";
    if (fromTask) {
      const before = roadAt(events, km, fieldCount);
      if (before.size(before.groupOf(id)) >= 2) start = km;
    }
    return { rider_id: id, result, km: result === "caught" ? last.km : result === "failed" ? miss.km : top, top_km: top, log_km: num(e.km) ?? top, start_km: start, tried: Boolean(miss),
      from_task: fromTask && start != null, climb_name: climb.name };
  });
}

/** Starten på de angreb, som kun opgaven og udfaldet viser. Loggen kender ikke tiden. */
export const climbAttackStarts8045 = (events, opts = {}) => climbAttackFacts8045(events, opts).filter((f) => f.from_task)
  .map((f) => ({ rider_id: f.rider_id, phase: "started", km: f.start_km, time: null, climb_name: f.climb_name, from_task: true }));

/**
 * Det, angrebene på nedkørslerne gav. Motoren måler gevinsten for enden af vejstykket, så den står dér og aldrig i
 * samme linje som angrebet. Tiden er gruppens egen, når loggen har målt den, eller når alle de andre grupper er målt bag den.
 * Er gruppen hentet inden da, er det dét, angrebet gav, og den, der er sat eller styrtet, er ikke med. `start_km` er stedet for angrebet.
 *
 * @param {any[] | null | undefined} events  race_stage_timelines.events
 * @param {{ timelineVersion?: number | null }} [opts]
 * @returns {any[]}
 */
export function descentGains8045(events, { timelineVersion = null } = {}) {
  if (!Array.isArray(events) || (timelineVersion != null && num(timelineVersion) !== 2)) return [];
  const fieldCount = num(events.find((e) => e?.type === "stage_start")?.params?.field_count) ?? 0;
  return events.flatMap((e) => {
    const { group_id: grp, rider_ids: riders, gained_seconds: gained, direction } = e?.params ?? {};
    const km = num(e?.km), gap = Math.round(num(gained) ?? 0);
    if (e?.type !== "finale_attack" || direction !== "descent" || km == null || gap < 1 || !idsOf(riders).length) return [];
    if (events.some((x) => x?.type === "group_merged" && x.params?.group_id === grp && placeKm(x) >= placeKm(e) - EPS_KM && placeKm(x) <= km + EPS_KM)) return [];
    const road = roadAt(events, km, fieldCount);
    const still = idsOf(riders).filter((id) => road.groupOf(id) === grp);
    if (!still.length) return [];
    const there = events.filter((x) => x?.type === "gap_update" && placeKm(x) === km && placeTime(x) != null);
    const clock = (x) => /** @type {number} */ (placeTime(x)); // `there` har kun målte tider
    const own = there.find((x) => x.params.group_id === grp);
    const next = there.reduce((a, x) => (!a || clock(x) < clock(a) ? x : a), null);
    const lead = next ? num(next.params.gap_seconds) ?? 0 : 0;
    // Kører en gruppe på vejen, som ikke er målt dér, kan den være foran.
    const allBehind = lead > 0 && [...road.alive].every((g) => g === grp || road.size(g) < 1 || there.some((x) => x.params.group_id === g));
    const time = own ? placeTime(own) : allBehind ? clock(next) - lead : null;
    return attackStoryLines8045(still.map((id) => ({ rider_id: id, phase: "gained", km, time, gap_seconds: gap })))
      .map((line) => ({ ...line, start_km: placeKm(e) }));
  });
}

/**
 * Filmens linjer: hændelser, der skete på samme sted, samme tid og med samme udfald,
 * bliver én linje med flere navne (fx tre ryttere, der kører fra feltet sammen).
 */
/** Ryttere, der er i begge lister. Kender loggen ikke den ene, er svaret ukendt. */
const inBoth = (a, b) => (a && b ? a.filter((id) => b.includes(id)) : null);

/**
 * @param {any[] | null | undefined} entries
 * @returns {any[]}
 */
export function attackStoryLines8045(entries) {
  const lines = [];
  const byKey = new Map();
  for (const e of entries ?? []) {
    const key = [e.phase, e.km, e.time ?? "", e.known_time ?? "", e.group ?? "", e.cause ?? "", e.at ?? "", e.gap_seconds ?? "", e.trend ?? "",
      e.from_group_id ?? "", e.into_group_id ?? "", e.outnumbered ?? ""].join("|");
    const hit = byKey.get(key);
    if (hit) {
      if (!hit.rider_ids.includes(e.rider_id)) hit.rider_ids.push(e.rider_id);
      hit.group_rider_ids = inBoth(hit.group_rider_ids, e.group_rider_ids);
      continue;
    }
    const line = {
      id: `attackStory-${e.phase}-${e.km}-${e.time ?? "unknown"}-${e.rider_id}`,
      kind: "attackStory",
      phase: e.phase,
      km: e.km,
      kmTo: null,
      span: false,
      time: e.time,
      known_time: e.known_time ?? e.time,
      from_group_id: e.from_group_id,
      into_group_id: e.into_group_id,
      rider_ids: [e.rider_id],
      climb_name: e.climb_name ?? null,
      group: e.group ?? null,
      group_rider_ids: e.group_rider_ids ?? null,
      group_size: e.group_size ?? null,
      cause: e.cause ?? null,
      at: e.at ?? null,
      gap_seconds: e.gap_seconds ?? null,
      trend: e.trend ?? null,
      outnumbered: e.outnumbered ?? null,
    };
    byKey.set(key, line);
    lines.push(line);
  }
  return lines.sort(chronology);
}

/**
 * De tidlige angrebs linjer, højst fire pr. angreb: den første, den største og den seneste målte afstand og ét udfald.
 * Deler angriberne sig, gælder afstanden dem, der er længst fremme, og udfaldet den største afstand, der holdt hjem.
 * Udviklingen siges kun, når den både er rytterens egen siden sidste måling mod samme gruppe og passer med den
 * forrige linje, der vises.
 *
 * @param {any[] | null | undefined} entries  attackStory8045 med `early`
 * @returns {any[]}
 */
export function earlyAttackLines8045(entries) {
  const attacks = new Map();
  for (const e of entries ?? []) {
    if (!attacks.has(e.attack_id)) attacks.set(e.attack_id, []);
    attacks.get(e.attack_id).push(e);
  }
  const lines = [...attacks.values()].flatMap((own) => {
    const all = attackStoryLines8045(own);
    const head = new Map();
    for (const l of all) {
      if (l.phase !== "checkpoint") continue;
      const best = head.get(l.km);
      if (!best || l.gap_seconds > best.gap_seconds) head.set(l.km, { ...l });
      else if (l.gap_seconds === best.gap_seconds && l.time === best.time && l.group === best.group) {
        // Samme sted og samme afstand: én linje, også når de er kommet dertil hver sin vej.
        best.rider_ids = [...new Set([...best.rider_ids, ...l.rider_ids])];
        best.group_rider_ids = inBoth(best.group_rider_ids, l.group_rider_ids);
        if (l.trend !== best.trend) best.trend = null;
      }
    }
    const gaps = [...head.values()];
    const largest = gaps.reduce((a, b) => (b.gap_seconds > (a?.gap_seconds ?? 0) ? b : a), null);
    const shown = gaps.filter((l, i) => i === 0 || l === largest || i === gaps.length - 1);
    shown.forEach((l, i) => {
      const before = shown[i - 1]?.gap_seconds;
      const seen = before == null ? null : l.gap_seconds > before ? "growing" : l.gap_seconds < before ? "shrinking" : "steady";
      if (l.trend !== seen) l.trend = null;
    });
    // Holdt nogen fra angrebet hjem, er udfaldet den største afstand. Ellers er det, hvad der skete med dem forrest.
    const held = all.filter((l) => l.phase === "held").reduce((a, b) => (b.gap_seconds > (a?.gap_seconds ?? 0) ? b : a), null);
    const front = shown.at(-1)?.rider_ids;
    const end = held ?? all.filter((l) => ["caught", "dropped", "held"].includes(l.phase) && (!front || l.rider_ids.some((id) => front.includes(id)))).at(-1);
    return [...shown, ...(end ? [end] : [])].map((l) => ({ ...l, id: `early-${l.id}`, start_km: own[0].start_km, start_time: own[0].start_time }));
  });
  return lines.sort(chronology);
}

/** En afstand i hele sekunder som minutter og sekunder (til teksten: fulde ord, intet tal-format). */
export function gapParts8045(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  return { minutes: Math.floor(s / 60), seconds: s % 60, total: s };
}
