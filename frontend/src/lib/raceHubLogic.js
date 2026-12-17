// frontend/src/lib/raceHubLogic.js
// Race Hub Fase 1: rene UI-helpers til trup-fordeling-board'et. Holder komponenterne
// thin + giver node --test-dækning. Ingen React, ingen I/O.

// Status-chip for en kolonne. withdrawn vinder; ellers under/over/præcis target.
// `max` (valgfri) = øvre grænse; uden den behandles target som max (uændret adfærd).
// Rod A (#1823): kladde-redigering kan transient gå OVER max (add-først-bytte på en
// fuld 6/6-trup), så vi skelner "overfull" fra "full" → ærlig "for mange"-besked.
export function computeColumnStatus({ selected, target, withdrawn, max }) {
  if (withdrawn) return { kind: "withdrawn", selected, target };
  const upper = Number.isFinite(max) ? max : target;
  if (selected > upper) return { kind: "overfull", selected, target };
  if (selected >= target) return { kind: "full", selected, target };
  return { kind: "understaffed", selected, target };
}

// (Auto-gem-når-fuld + canFieldFullLineup udgået 28/6: board'et bruger nu eksplicit Gem +
// tillader delvis trup. Se RaceHubBoard.saveAll + backend validateSelection.)

// To in-game-dag-vinduer overlapper hvis de deler mindst én FAKTISK løbsdag (#4173):
// bærer begge sider en days-array (backendens raceBindingWindow serialiserer den), skæres
// mængderne — et etapeløb med pause binder IKKE pausedagene. Ellers spænd-fallback (inkl.
// ender). Spejler backend raceBinding.windowsOverlap. Defensiv mod null (intet vindue →
// ingen binding).
export function windowsOverlap(a, b) {
  if (!a || !b) return false;
  if (Array.isArray(a.days) && Array.isArray(b.days)) {
    const bDays = new Set(b.days);
    return a.days.some((d) => bDays.has(d));
  }
  return a.start <= b.end && b.start <= a.end;
}

// Er rytteren bundet væk fra `forRaceId` (udtaget i et ANDET kolonne-løb hvis IN-GAME-dag-
// vindue overlapper forRaceId's)? Kronologi-rebuild (2026-06-28): to løb på samme IRL-dag
// binder KUN hvis deres game-dage overlapper — så en rytter må gerne køre to løb på samme
// kalenderdato når de ligger på forskellige in-game-dage. `bindingMap[riderId]` = liste af
// { id, window } (game-dag-vindue pr. kolonne rytteren er i). `forWindow` = forRaceId's vindue.
export function isRiderBound({ bindingMap, riderId, forRaceId, forWindow }) {
  const entries = bindingMap?.[riderId];
  if (!entries || !entries.length) return false;
  return entries.some((e) => e.id !== forRaceId && windowsOverlap(e.window, forWindow));
}

// #6383: har rytteren trænet i dag (Train now) og er dermed låst i dette løb? Låsen følger
// distribution-svaret (column.trainNowLock.riderIds), samme kilde som udtagelsespanelet.
export function isTrainNowLockedInColumn(column, riderId) {
  return Array.isArray(column?.trainNowLock?.riderIds) && column.trainNowLock.riderIds.includes(riderId);
}

// #3428: hvor mange løb og ryttere rammer "Ryd dag"? Kladden tæller, hvis der er én, ellers serverens
// udtagelse. #9499: et løb, hvor en gemt rytter er låst af "Træn nu", springes over af serveren og tælles
// derfor ikke med; ellers ville dialogen love at fjerne ryttere, der bliver stående.
export function dayClearImpact(columns, drafts = {}) {
  const raceIds = new Set();
  const riderIds = new Set();
  for (const column of columns ?? []) {
    const saved = column.selection?.rider_ids || [];
    if (column.withdrawn || saved.some((id) => isTrainNowLockedInColumn(column, id))) continue;
    const ids = drafts[column.id]?.rider_ids || saved;
    if (!ids.length) continue;
    raceIds.add(column.id);
    for (const id of ids) riderIds.add(id);
  }
  return { races: raceIds.size, riders: riderIds.size };
}

// #6383: ét samlet banner-grundlag for board og matrix: hvor mange ryttere er låst, og hvornår
// trykkede holdet (tidligste pressedAt). locks = iterable af { riderIds, pressedAt } | null.
export function trainNowLockSummary(locks) {
  const riders = new Set();
  let pressedAt = null;
  for (const lock of locks ?? []) {
    if (!lock?.riderIds?.length) continue;
    for (const id of lock.riderIds) riders.add(id);
    if (lock.pressedAt && (!pressedAt || lock.pressedAt < pressedAt)) pressedAt = lock.pressedAt;
  }
  return { count: riders.size, pressedAt };
}

// Kan rytteren tilføjes kolonne-løbet? (ikke afmeldt/låst, ikke allerede udtaget, ikke
// game-dag-bundet i et andet kolonne-løb). Delt af puljen (lås-tilstand) + popover (mål-liste).
//
// #3410: betingelserne stod DUPLIKERET her og i riderColumnState nedenfor. Puljens lås kom fra
// denne (fire mulige grunde), mens forklaringsteksten kom fra en helt anden udledning der kun
// dækkede overlap — derfor kunne en rytter renderes låst uden en eneste begrundelse. Nu er
// riderColumnState den ENESTE klassifikator, og denne er dens boolske skygge: tilføjbar ==
// "available". Rør ikke den ækvivalens uden at rette begge (raceHubLogic.test.js vogter den).
export function canAddRiderToColumn({ column, bindingMap, riderId, outgoing = false }) {
  return riderColumnState({ column, bindingMap, riderId, outgoing }) === "available";
}

// #4295: hvor mange af holdets ryttere er FRIE til netop dette løb — raske, ikke bundet i
// et overlappende kolonne-løb, ikke allerede i denne kolonne. Det er tallet der afgør om
// assistenten kan løfte en delvis trup op til gulvet (6) ved løbstid, og dermed om holdet
// overhovedet stiller op. `availableCount` fra selection-endpointet duer IKKE til det: den
// er hele den raske trup og trækker aldrig bundne ryttere fra (den utætte antagelse
// #4175's escape-ventil hvilede på). Genbruger canAddRiderToColumn, så puljen, popoveren
// og denne optælling ikke kan blive uenige om hvem der er ledig.
export function freeRiderCountForColumn({ column, roster = [], bindingMap }) {
  if (!column) return 0;
  // #4119: en udgående rytter er ikke fri til et nyt løb — samme skel som backendens
  // availableCount bruger, så pulje, popover og tælling ikke kan blive uenige.
  return roster.filter((r) => !r.injured && canAddRiderToColumn({ column, bindingMap, riderId: r.id, outgoing: Boolean(r.outgoing) })).length;
}

// #1984: hvilket ANDET kolonne-løb blokerer rytteren fra `column` (det overlappende løb han
// allerede er i)? Returnerer kolonnen {id, name, ...} eller null. Bruges af popover/pulje til
// at sige HVORFOR en rytter er optaget — ikke bare at han er det.
export function overlapConflictColumn({ column, columns = [], bindingMap, riderId }) {
  if (!column) return null;
  const entries = bindingMap?.[riderId];
  if (!entries || !entries.length) return null;
  const hit = entries.find((e) => e.id !== column.id && windowsOverlap(e.window, column.bindingWindow));
  if (!hit) return null;
  // #2256: løb uden for brættet (eksterne bindings) er ikke i `columns` — bær navnet fra
  // binding-entry'en igennem, så UI'et stadig kan sige "optaget i <løbsnavn>".
  return columns.find((c) => c.id === hit.id) || { id: hit.id, name: hit.name ?? null };
}

// #1984: klassificér en rytters forhold til ét kolonne-løb i dag. Driver tilgængeligheds-UI'et:
//   "riding"    — allerede udtaget i løbet
//   "locked"    — løbet er afmeldt/startet (kan ikke ændres)
//   "overlap"   — blokeret fordi rytteren er i et tids-overlappende løb
//   "trainNow"  — rytteren har trænet i dag (Train now, #6139/#6383) og er afgjort for løbet
//   "available" — kan tilføjes
export function riderColumnState({ column, bindingMap, riderId, outgoing = false }) {
  if (!column) return "locked";
  // #6383: Train now-låsen er pr. rytter og pr. løb; den er afgjort også for en rytter der
  // allerede er udtaget (han kan hverken ind eller ud), så den vinder over "riding".
  if (isTrainNowLockedInColumn(column, riderId)) return "trainNow";
  if ((column.selection?.rider_ids || []).includes(riderId)) return "riding";
  // #4119: solgt rytter med parkeret holdskifte. "riding" vinder over dette — han
  // kører det løb han allerede er udtaget til færdigt — men han kan ikke tilføjes
  // et NYT løb (#2579). Før stod han slet ikke i truppen; nu står han med en grund.
  if (outgoing) return "outgoing";
  if (column.withdrawn || column.lineup_locked) return "locked";
  if (isRiderBound({ bindingMap, riderId, forRaceId: column.id, forWindow: column.bindingWindow })) return "overlap";
  return "available";
}

// #3410: HVORFOR er rytteren låst i puljen? Puljen låser en chip når rytteren ikke kan tilføjes
// NOGEN kolonne, og det kan skyldes fire ting (afmeldt løb, startet løb, allerede udtaget,
// overlap). Forklaringen blev før udledt af et løbsnavn, som kun overlap-grenen kunne levere —
// ramte låsen "alle dagens løb er startet" eller "alle er afmeldt", stod chippen låst uden tekst
// (@thelamba, Discord 5/8). Her udledes årsagen af NØJAGTIG de samme kolonne-tilstande som
// låsen selv, så pulje, popover og freeRiderCountForColumn ikke kan blive uenige.
//
// Returnerer null når rytteren IKKE er låst, ellers { code, raceId, raceName }:
//   "bound_overlap"        — optaget i et løb der overlapper (raceName når løbet har et navn)
//   "all_races_started"    — alle dagens løb er begyndt (lineup_locked)
//   "all_races_withdrawn"  — holdet har meldt fra alle dagens løb
//   "all_races_unavailable"— blandet startet/afmeldt, eller ingen løb på brættet
//
// Afmeldte løb navngives ALDRIG som årsag (Rod A, #1823: de låser ikke, og draftBindingMap
// springer dem over) — derfor kigger navne-opslaget kun på ikke-afmeldte kolonner.
export function riderLockReason({ riderId, columns = [], bindingMap, outgoing = false }) {
  const states = columns.map((column) => ({ column, state: riderColumnState({ column, bindingMap, riderId, outgoing }) }));
  if (states.some((s) => s.state === "available")) return null;

  // #6383: trænet i dag — den mest handlingsbare forklaring, og den gælder rytteren, ikke et løb.
  if (states.some((s) => s.state === "trainNow")) return { code: "trained_today", raceId: null, raceName: null };

  // Det løb han faktisk er udtaget i er den mest handlingsbare forklaring.
  const riding = states.find((s) => s.state === "riding" && !s.column?.withdrawn);
  if (riding) return { code: "bound_overlap", raceId: riding.column.id ?? null, raceName: riding.column.name ?? null };

  // #4119: solgt rytter — den mest handlingsbare forklaring når han ikke allerede
  // kører et af dagens løb. Skal stå FØR overlap/started/withdrawn: de forklarer
  // dagens løb, dette forklarer rytteren.
  if (outgoing) return { code: "outgoing_transfer", raceId: null, raceName: null };

  // Ellers: bundet af et overlappende løb — kolonne eller ekstern binding (#2256).
  const overlap = states.find((s) => s.state === "overlap");
  if (overlap) {
    const hit = overlapConflictColumn({ column: overlap.column, columns, bindingMap, riderId });
    return { code: "bound_overlap", raceId: hit?.id ?? null, raceName: hit?.name ?? null };
  }

  // Ingen binding i spil: så er kolonnerne utilgængelige i sig selv. Samme prædikat som
  // riderColumnState's "locked"-gren, blot delt i sine to grunde.
  // #6740: en did_not_start-kolonne er også withdrawn (inaktiv), men den er et startet løb,
  // ikke et frivilligt fravalg — tæl den som startet i forklaringen.
  const withdrawn = states.filter((s) => s.column?.withdrawn && !s.column?.did_not_start).length;
  const started = states.filter((s) => s.column && (!s.column.withdrawn || s.column.did_not_start) && s.column.lineup_locked).length;
  if (started > 0 && withdrawn === 0) return { code: "all_races_started", raceId: null, raceName: null };
  if (withdrawn > 0 && started === 0) return { code: "all_races_withdrawn", raceId: null, raceName: null };
  return { code: "all_races_unavailable", raceId: null, raceName: null };
}

// #3410: låse-årsag → færdig tekst. Samme mønster som raceGameDayLabel ovenfor (kalderen sender
// sin `t`), så nøglevalget er unit-testet ét sted og ikke kan drive fra hinanden mellem pulje og
// popover. null ind → null ud (ikke låst → ingen tekst).
export function riderLockLabel({ reason, t }) {
  if (!reason || typeof t !== "function") return null;
  if (reason.code === "bound_overlap") {
    return reason.raceName
      ? t("racehub.boundNamed", { race: reason.raceName })
      : t("racehub.lockBoundUnnamed");
  }
  if (reason.code === "outgoing_transfer") return t("racehub.lockOutgoing");
  if (reason.code === "trained_today") return t("selection.trainNowLock.rider");
  if (reason.code === "all_races_started") return t("racehub.lockAllStarted");
  if (reason.code === "all_races_withdrawn") return t("racehub.lockAllWithdrawn");
  return t("racehub.lockUnavailable");
}

// #1984/#1983: alle ægte overlap-konflikter i kladden — en rytter udtaget i to løb hvis game-dag-
// vinduer overlapper. Driver den NAVNGIVNE gem-fejl (i stedet for backendens opake kode) + en
// proaktiv advarsel. Returnerer [{ riderId, raceIds:[a,b], raceNames:[a,b] }] (afmeldte løb tæller ikke).
export function findSelectionOverlaps({ columns = [] }) {
  const out = [];
  const active = columns.filter((c) => c && !c.withdrawn);
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i], b = active[j];
      if (!windowsOverlap(a.bindingWindow, b.bindingWindow)) continue;
      const setB = new Set(b.selection?.rider_ids || []);
      for (const id of a.selection?.rider_ids || []) {
        if (setB.has(id)) out.push({ riderId: id, raceIds: [a.id, b.id], raceNames: [a.name, b.name] });
      }
    }
  }
  return out;
}

// Visnings-status for et løb (#1828). Backend SKRIVER ALDRIG 'active' (det ville bryde
// finalization-invarianterne); i stedet afledes "live" af fremdriften: et etapeløb er
// "live" når mindst én — men ikke alle — etaper er kørt. Pure → delt af Dashboard,
// RaceDetailPage og RacesPage-badge, så de tre flader aldrig kan vise hver sin status.
//   "completed"  — status='completed', ELLER alle etaper kørt (status-flip undervejs)
//   "live"       — status='scheduled' og 0 < stages_completed < stages
//   "scheduled"  — status='scheduled' og endnu ingen etaper kørt
//   (anden status passeres uændret igennem)
export function deriveRaceStatus(status, stagesCompleted, stages) {
  const completed = Number.isFinite(stagesCompleted) ? stagesCompleted : 0;
  const total = Number.isFinite(stages) && stages > 0 ? stages : 1;
  if (status === "completed") return "completed";
  if (status === "scheduled") {
    if (completed >= total) return "completed";
    if (completed > 0) return "live";
    return "scheduled";
  }
  return status;
}

// Per-pulje ETAPE-tæller (#1829). Den gamle tæller var sæson-GLOBAL
// (seasons.race_days_completed = sum(stages) over completede løb) og viste forkert
// tal for managerens egen pulje. Her summeres KUN puljens egne løb, og igangværende
// etaper TÆLLER med (i modsætning til sum-completed-mønsteret), så "kørt / muligt"
// er ærligt mens et etapeløb stadig kører. Pure → testbar + klient-side (ingen
// migration). `races` = puljens løb [{ status, stages, stages_completed }].
//
// #4245: hed poolRaceDayTotals og kaldte resultatet løbsdage. Den summerer
// races.stages, og en løbsdag er den in-game-dag der binder rytteren
// (docs/CALENDAR_RULES.md §0) — den kan rumme etaper fra flere løb og kan aldrig
// udledes af et etapetal. Navn og copy siger nu ETAPER, som er det den tæller.
//   completed  — etaper kørt: completede løb tæller alle stages, igangværende
//                tæller stages_completed (klampet til [0, stages])
//   total      — puljens samlede etaper = sum(stages)
//   inProgress — etaper der hører til løb som STADIG kører (delmængde af completed)
export function poolStageTotals(races = []) {
  let completed = 0;
  let total = 0;
  let inProgress = 0;
  for (const r of races || []) {
    const rawStages = Number(r?.stages);
    const stages = Number.isFinite(rawStages) && rawStages > 0 ? rawStages : 1;
    const done = Math.min(Math.max(Number(r?.stages_completed) || 0, 0), stages);
    total += stages;
    const view = deriveRaceStatus(r?.status, done, stages);
    if (view === "completed") {
      completed += stages;
    } else if (view === "live") {
      completed += done;
      inProgress += done;
    }
    // "scheduled" → 0 løbsdage kørt
  }
  return { completed, total, inProgress };
}

// Fit-tier fra suitability-score (0-100): ord-anker til den delte fit-bar (Strong/
// Average/Poor). Heuristiske tærskler, centraliseret så de er nemme at rekalibrere.
// null hvis score mangler (rytter uden beregnet egnethed).
export function fitTier(score) {
  if (!Number.isFinite(score)) return null;
  if (score >= 66) return "strong";
  if (score >= 40) return "average";
  return "poor";
}

// Friskheds-tier fra fatigue (0-100). Erstatter det magiske `fatigue>50` (RaceColumn)
// med én delt, læsbar skala. null hvis fatigue mangler.
export function freshnessTier(fatigue) {
  if (fatigue == null) return null;
  const f = Number(fatigue);
  if (!Number.isFinite(f)) return null;
  if (f >= 67) return "tired";
  if (f >= 34) return "ok";
  return "fresh";
}

// #2195: gruppér dagens kolonne-løb efter in-game løbsdag, så brættet kan vise tydelige
// "Race day N"-sektioner når én rigtig dato er komprimeret til flere spil-dage. Kolonner uden
// game_day (null) samles i en trailing gruppe (gameDay=null) så de aldrig blander sig med de
// dag-mærkede. Bevarer kolonnernes indbyrdes rækkefølge inden for hver gruppe. Pure → testbar.
// Returnerer [{ gameDay, gameDayEnd, columns }] sorteret efter gameDay (null sidst).
export function groupColumnsByGameDay(columns = []) {
  const byDay = new Map();
  for (const c of columns) {
    const key = Number.isFinite(c?.game_day) ? c.game_day : null;
    if (!byDay.has(key)) byDay.set(key, { gameDay: key, gameDayEnd: c?.game_day_end ?? key, columns: [] });
    const g = byDay.get(key);
    g.columns.push(c);
    if (Number.isFinite(c?.game_day_end)) g.gameDayEnd = Math.max(g.gameDayEnd ?? c.game_day_end, c.game_day_end);
  }
  return [...byDay.values()].sort((a, b) => {
    if (a.gameDay == null) return 1;
    if (b.gameDay == null) return -1;
    return a.gameDay - b.gameDay;
  });
}

// #1984/#2195: når en rytter kan tilføjes et kolonne-løb OG allerede er udtaget i et ANDET
// ikke-afmeldt løb på brættet (som pr. definition ligger på en anden — ikke-overlappende —
// spil-dag, ellers ville han være bundet), returnér det andet løbs navn + spil-dag, så popoveren
// positivt kan forklare "samme dag, men race day N — kan bruges begge steder" i stedet for at lade
// genbrug se vilkårlig ud. null hvis rytteren ikke er i noget andet løb. Pure → testbar.
export function sameDayCompatibilityHint({ column, columns = [], riderId }) {
  if (!column) return null;
  for (const c of columns) {
    if (c.id === column.id || c.withdrawn) continue;
    if ((c.selection?.rider_ids || []).includes(riderId)) {
      return { raceId: c.id, name: c.name ?? null, gameDay: Number.isFinite(c.game_day) ? c.game_day : null };
    }
  }
  return null;
}

// #1925 + kronologi-rebuild: kladde-bevidst binding. Pr. rytter: de IKKE-afmeldte kolonne-løb
// han er i kladden, MED hvert løbs in-game-dag-vindue, så isRiderBound kun binder mod løb hvis
// game-dage faktisk overlapper (samme IRL-dag ≠ binding når game-dagene er forskellige).
// Erstatter den stale server-bindingMap i popover/pulje, så live-redigeringer afspejles straks.
export function draftBindingMap(columns = []) {
  const map = {};
  for (const c of columns) {
    if (c.withdrawn) continue;
    for (const id of c.selection?.rider_ids || []) (map[id] ||= []).push({ id: c.id, window: c.bindingWindow ?? null });
  }
  return map;
}

// #2256: flet kladde-bindingen (dagens kolonner) med serverens eksterne bindings (holdets
// committede entries i løb UDEN FOR brættet), så en rytter optaget i et løb på en anden
// dag/pulje også greyes korrekt. Eksterne entries bærer { id, name, window } — navnet bruges
// til "optaget i <løbsnavn>" for løb der ikke er kolonner. Muterer ikke input. Pure → testbar.
// #3061: menneskelæsbar nedtælling til "Clear all"-konsekvens-dialogen — ægte differens til
// løbets faktiske starttidspunkt (ikke en kalenderdato). Minut-præcision, altid rundet OP
// (aldrig "0m" for et løb der reelt stadig er sekunder ude — det ville læse som "starter nu").
// null for ikke-positive/ugyldige differencer (kaldestedet filtrerer allerede disse fra —
// defensiv, ikke en forventet sti). Pure → testbar uden Date.now()-mocking (tager ms-diff).
export function formatStartsIn(diffMs) {
  if (!Number.isFinite(diffMs) || diffMs <= 0) return null;
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

// #3061: hvilke af de kandidat-løb backend'ens clear-preview returnerede skal dialogen vise,
// og skal den vises overhovedet? `races` = [{ id, name, startAt }] (allerede filtreret+sorteret
// server-side af buildClearPreview). Ren UI-beslutning: INGEN dialog uden mindst ét ægte
// kommende løb — en tom liste betyder alt allerede er kørt eller intet var valgt, og en dialog
// uden indhold ville kun være støj man klikker forbi (#3061-krav). Pure → testbar.
export function shouldShowClearAllDialog(races) {
  return Array.isArray(races) && races.length > 0;
}

export function mergeBindingMaps(base = {}, extra = {}) {
  const map = {};
  for (const [rid, entries] of Object.entries(base)) map[rid] = [...entries];
  for (const [rid, entries] of Object.entries(extra || {})) {
    if (!Array.isArray(entries)) continue;
    for (const e of entries) {
      if ((map[rid] ||= []).some((x) => x.id === e.id)) continue;
      map[rid].push(e);
    }
  }
  return map;
}

// #4193: løbskortets mærkat viste "Løbsdag {start}-{end}", altså et SPÆND, ikke de dage
// løbet faktisk binder. Et 7-etapers løb på løbsdag 10, 13, 17, 20, 23, 27, 28 læste
// som "Løbsdag 10-28", altså 19 dages binding hvor der reelt er 7. Bindingen har
// været korrekt siden #4173 (dag-mængde); kun teksten løj, og spillerne planlagde
// efter den (smukkethomsen + egomadsen, Discord 24/8).
//
// Erstatningen er løbets DATOER. De kan ikke drive fra den in-game akse, de er dét
// manageren planlægger efter, og de bliver ikke forkerte hvis aksen senere gøres
// sammenhængende. Løbsdags-tallet står fortsat på brættets dags-overskrifter, hvor
// det ER sandt (groupColumnsByGameDay ovenfor).
//
// Ren funktion: ingen Date.now(), ingen locale-gæt — kalderen sender sit i18n-sprog.
// Samme dato i begge ender (endagsløb) giver ét datostykke, ikke "30. aug - 30. aug".
export function raceDateRangeLabel({ startMs, endMs, locale = "en" } = {}) {
  if (!Number.isFinite(startMs)) return null;
  const fmt = new Intl.DateTimeFormat(locale, {
    timeZone: "Europe/Copenhagen", day: "numeric", month: "short",
  });
  const start = fmt.format(new Date(startMs));
  if (!Number.isFinite(endMs)) return start;
  const end = fmt.format(new Date(endMs));
  // Bindestreg, ikke en-dash. Ingen em- eller en-dash i spiller-vendt copy
  // (ejer-regel). tone-check-em-dash.mjs scanner kun locales og prosa-sider,
  // ikke komponent-JSX, saa denne stod live indtil #4296.
  return start === end ? start : `${start} - ${end}`;
}

// #4296: HÅRD INVARIANT, må IKKE brydes.
// DISPLAY-tal kommer KUN fra column.game_day / column.game_day_end.
// column.bindingWindow bruges KUN til den booleske overlap-test (windowsOverlap
// ovenfor), ALDRIG til et tal.
//
// Grunden: raceBindingWindow (backend/lib/raceBinding.js:75-87) falder tilbage
// til CET-dag-ordinaler (~20.000) når bare én schedule-række mangler game_day,
// mens raceGameDaySpan (samme fil, :99-104) returnerer null i præcis den
// situation. Blandes de to nøglerum, skriver fladen "Deler dagene 20123-20124".
//
// Ejer-beslutning 27/8: løbsdage vises 1-baserede. RACE_DAY_DISPLAY_OFFSET er
// den ENESTE plads i frontenden hvor en 0-baseret game_day bliver et vist tal.
// Ingen anden fil må skrive "+ 1" på en løbsdag.
export const RACE_DAY_DISPLAY_OFFSET = 1;

export function toDisplayRaceDay(gameDay) {
  return Number.isFinite(gameDay) ? gameDay + RACE_DAY_DISPLAY_OFFSET : null;
}

// "Race day 6" | "Race days 6-7" | null. null når spændet mangler → kalderen
// tegner intet (samme null-defensiv som raceGameDaySpan).
export function raceGameDayLabel({ start, end, t }) {
  const s = toDisplayRaceDay(start);
  if (s == null) return null;
  const e = toDisplayRaceDay(end) ?? s;
  return e > s
    ? t("racehub.raceDays", { start: s, end: e })
    : t("racehub.raceDay", { day: s });
}

// Hvilke ANDRE kolonner på brættet deler løbsdage med denne? Prædikatet er
// windowsOverlap på bindingWindow (spejler backend). TALLENE kommer fra
// game_day/game_day_end. Aldrig omvendt, se HÅRD INVARIANT ovenfor.
export function raceDayOverlaps({ columns = [], columnId }) {
  const self = columns.find((c) => c?.id === columnId);
  if (!self || self.withdrawn) return [];
  const out = [];
  for (const o of columns) {
    if (!o || o.id === columnId || o.withdrawn) continue;
    if (!windowsOverlap(self.bindingWindow, o.bindingWindow)) continue;
    const aS = self.game_day, aE = self.game_day_end ?? self.game_day;
    const bS = o.game_day, bE = o.game_day_end ?? o.game_day;
    const known = [aS, aE, bS, bE].every(Number.isFinite);
    const s = known ? Math.max(aS, bS) : null;
    const e = known ? Math.min(aE, bE) : null;
    out.push({
      id: o.id,
      name: o.name ?? null,
      sharedStart: known && e >= s ? s : null,
      sharedEnd: known && e >= s ? e : null,
    });
  }
  return out.sort((a, b) =>
    (a.sharedStart ?? Infinity) - (b.sharedStart ?? Infinity) ||
    String(a.name ?? "").localeCompare(String(b.name ?? "")));
}

// Ægte clash: en rytter står i BEGGE løb i kladden. Bygger på den eksisterende
// findSelectionOverlaps ovenfor, som allerede driver den navngivne gem-fejl.
// Ingen ny overlap-logik.
export function raceDayClashes({ columns = [], columnId }) {
  return findSelectionOverlaps({ columns })
    .filter((o) => o.raceIds.includes(columnId))
    .map((o) => {
      const otherIdx = o.raceIds[0] === columnId ? 1 : 0;
      return { riderId: o.riderId, otherId: o.raceIds[otherIdx], otherName: o.raceNames[otherIdx] };
    });
}

// #4317: raceDayClashes() returnerer med vilje én post pr. (riderId, modløb)-par
// (så RaceDayOverlapRow kan gruppere pr. modløb via otherId). Men en rytter der
// clasher med 3 modløb er stadig ÉN rytter i konflikt, ikke tre. UI-summeringer
// (fx "N ryttere i konflikt") skal bruge DENNE - tæl distinkte riderId'er, aldrig
// clashes.length direkte.
export function countDistinctClashRiders(clashes = []) {
  return new Set(clashes.map((c) => c.riderId)).size;
}
