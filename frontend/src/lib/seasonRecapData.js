// #2752/#2361 — real data-shaping for the season recap experience (SeasonRecapHero.jsx
// on /seasons + SeasonWrapNudgeCard.jsx on the dashboard). Ingen fetch, ingen React:
// disse funktioner tager rækker SeasonEndPage.jsx/DashboardPage.jsx allerede har hentet
// og afgør movement + highlights. seasonRecapCopy.js (samme mappe) ejer TONE/TEKST-
// nøgler ud fra movement; DENNE fil ejer DATAEN movement/highlights bygges af — samme
// adskillelse som seasonHonours.js (data) vs. dets forbrugere (tekst i komponenten).
import { divisionLabel } from "./divisionLabel.ts";

/** @param {{division?:number|null, league_division_id?:number|null}|null|undefined} row */
export function finishedGroupKey(row) {
  return row?.league_division_id == null ? `tier:${row?.division}` : `pool:${row.league_division_id}`;
}

/**
 * #9957 · Holdene i samme gruppe som ét hold i DEN sæson, rækkerne er fra
 * (season_standings, aldrig holdets nuværende pulje efter op-/nedrykning).
 * Samme nøgle som rangen beregnes på: puljen, ellers divisionen. AI-hold tæller
 * med, for de indgår også i rank_in_division.
 *
 * @param {Array<{division?:number|null, league_division_id?:number|null, rank_in_division?:number|null}>} rows
 * @param {{division?:number|null, league_division_id?:number|null}} own
 */
export function finishedGroupRows(rows, own) {
  const key = finishedGroupKey(own);
  return (rows || []).filter((row) => finishedGroupKey(row) === key);
}

/**
 * #9957 · Antal hold i gruppen, eller null når det ikke kendes. I de ældste sæsoner
 * er mange AI-holds rækker slettet, mens rangen stadig er fra den fulde gruppe.
 * Rangene i en gruppe er 1..N uden huller, så en rang over antallet af rækker
 * betyder, at der mangler rækker, og at antallet ville være forkert.
 *
 * @param {Array<{division?:number|null, league_division_id?:number|null, rank_in_division?:number|null}>} rows
 * @param {{division?:number|null, league_division_id?:number|null}} own
 * @returns {number|null}
 */
export function finishedGroupSize(rows, own) {
  const group = finishedGroupRows(rows, own);
  const lowestRank = group.reduce((max, row) => Math.max(max, row.rank_in_division ?? 0), 0);
  return group.length > 0 && lowestRank <= group.length ? group.length : null;
}

/**
 * #9957 · Gruppens navn til "i Division {division}": "2 A" ud fra puljens label.
 * Uden label bruges divisionsnummeret.
 *
 * @param {{division?:number|null, pool?:{label?:string|null}|null}} row  stillingsrækken
 *   med puljens label (league_divisions.label)
 * @returns {string}
 */
export function finishedGroupName(row) {
  return divisionLabel(row.pool?.label)?.replace(/^Division\s+/, "") || String(row.division);
}

/**
 * #9461 · Holdenes pointkurver: ét punkt pr. løb holdet har resultater i, med
 * løbets navn og pointene lagt sammen til og med løbet. Kommende løb, ungdomsløb og
 * andre puljers løb har ingen nøgle for holdet og giver derfor intet punkt.
 * Punkterne følger races.scheduled_for (første etapes start). Kalenderens date_text
 * er datoen i virkelighedens kalender og siger intet om rækkefølgen i spillet (#3197).
 *
 * @param {Array<{id: string, name: string, scheduled_for?: string|null}>} races
 * @param {Record<string, Record<string, number|string>>} teamRacePoints  {race_id: {team_id: point}}
 * @returns {Record<string, Array<{name: string, total: number}>>}
 */
export function buildTeamPointSeries(races, teamRacePoints) {
  const series = {};
  const startMs = (race) => Date.parse(race.scheduled_for ?? "") || Infinity;
  const inRaceOrder = [...(races || [])].sort((a, b) => {
    const [first, second] = [startMs(a), startMs(b)];
    return first === second ? 0 : first - second;
  });
  for (const race of inRaceOrder) {
    for (const [teamId, points] of Object.entries(teamRacePoints?.[race.id] || {})) {
      const own = (series[teamId] ||= []);
      const before = own.length ? own[own.length - 1].total : 0;
      own.push({ name: race.name, total: before + (Number(points) || 0) });
    }
  }
  return series;
}

/**
 * Op-/nedrykning som FAKTISK skete for et hold: sammenligner den division holdet
 * SLUTTEDE en given sæson i med den division holdet spiller i NÆSTE sæson.
 * Bruger PRÆCIS samme retning som teamPalmares.js's buildSeasonHistory (lavere
 * divisionsnummer = op, division 1 er toppen) og samme tre værdier som
 * seasonRecapCopy.js's movementTone/movementLabelKey forventer.
 *
 * @param {number|null|undefined} finishedDivision  division holdet sluttede DENNE sæson i
 * @param {number|null|undefined} nextDivision       division holdet har/får NÆSTE sæson
 * @returns {"promoted"|"relegated"|"maintained"|null}  null = ukendt (mangler data)
 */
export function computeSeasonMovement(finishedDivision, nextDivision) {
  if (finishedDivision == null || nextDivision == null) return null;
  if (nextDivision < finishedDivision) return "promoted";
  if (nextDivision > finishedDivision) return "relegated";
  return "maintained";
}

/**
 * Hvilken division skal bruges som "næste sæson"-reference for et hold, når man
 * kigger på en AFSLUTTET sæsons recap? Foretrækker en RIGTIG season_standings-
 * række for efterfølgersæsonen (findes så snart transitionen har kørt, FØR
 * noget løb er kørt — verificeret mod prod: season_standings seedes for den nye
 * sæson med det samme). Falder KUN tilbage til holdets nuværende teams.division
 * hvis efterfølgersæsonen er den AKTIVE sæson (så vi ved nutids-divisionen
 * reelt stammer fra netop denne overgang, ikke en senere sæson).
 *
 * @param {object} p
 * @param {number|null} [p.nextSeasonStandingDivision]  season_standings.division for
 *   holdet i efterfølgersæsonen, hvis rækken findes
 * @param {string|null} [p.nextSeasonStatus]  status for efterfølgersæsonen ("active"/
 *   "completed"/"upcoming"), eller null hvis efterfølgersæsonen slet ikke findes endnu
 * @param {number|null} [p.currentTeamDivision]  teams.division lige nu
 * @returns {number|null}
 */
export function resolveNextDivision({
  nextSeasonStandingDivision = null,
  nextSeasonStatus = null,
  currentTeamDivision = null,
} = {}) {
  if (nextSeasonStandingDivision != null) return nextSeasonStandingDivision;
  if (nextSeasonStatus === "active" && currentTeamDivision != null) return currentTeamDivision;
  return null;
}

/**
 * #3341-ish shared helper (season recap polish) — computeSeasonMovement +
 * resolveNextDivision, ét kald. SeasonEndPage.jsx brugte allerede den robuste
 * resolveNextDivision-sti (rigtig season_standings-række for næste sæson,
 * kun fallback til teams.division), mens DashboardPage.jsx's dashboard-nudge
 * kaldte computeSeasonMovement direkte med team.division — to stier til
 * "samme" tal der kunne drifte fra hinanden. Denne funktion er den ENE sti,
 * så begge overflader deler nøjagtig samme logik.
 *
 * @param {object} p
 * @param {number|null|undefined} p.finishedDivision  division holdet SLUTTEDE sæsonen i
 * @param {number|null} [p.nextSeasonStandingDivision]
 * @param {string|null} [p.nextSeasonStatus]
 * @param {number|null} [p.currentTeamDivision]
 * @returns {"promoted"|"relegated"|"maintained"|null}
 */
export function resolveSeasonMovement({
  finishedDivision,
  nextSeasonStandingDivision = null,
  nextSeasonStatus = null,
  currentTeamDivision = null,
} = {}) {
  const nextDivision = resolveNextDivision({ nextSeasonStandingDivision, nextSeasonStatus, currentTeamDivision });
  return computeSeasonMovement(finishedDivision, nextDivision);
}

/**
 * #5753 · Er verdict-svaret en ægte dom? Kræver enabled + mindst én kvittering
 * (goalsMet != null) + mindst ét mål. Et mandat uden kvitteringer giver ingen
 * highlight i stedet for et opdigtet "0 af N".
 * @param {object|null|undefined} v
 * @returns {boolean}
 */
export function isBoardVerdictShowable(v) {
  return Boolean(
    v?.enabled === true
    && Number.isFinite(v.goalsMet)
    && Number.isFinite(v.goalsTotal)
    && v.goalsTotal > 0
  );
}

/**
 * #5390 · Ren derivation: hvilke stat-nøgler viser SeasonRecapHero's statistik-
 * række ("holdets recap-række"), og med hvilken rå værdi. Ingen i18n/format
 * her — samme adskillelse som resten af filen (komponenten ejer label/tekst,
 * her ejes kun DATAEN). Rækkefølgen er den bindende UI-orden.
 *
 * @param {object} p
 * @param {number|null} [p.rank]
 * @param {number|null} [p.points]
 * @param {number|null} [p.stageWins]
 * @param {number} [p.prizeWon]
 * @param {number} [p.classicWins]  #5390 · vises KUN som en 5. tile når > 0
 *   (TASTE P11, docs/design/TASTE.md: intet tal for noget der ikke findes).
 * @returns {Array<{key:"rank"|"points"|"stageWins"|"prize"|"classicWins", value:number|null}>}
 */
export function buildRecapStatKeys({ rank = null, points = 0, stageWins = 0, prizeWon = 0, classicWins = 0 } = {}) {
  const keys = [
    { key: "rank", value: rank },
    { key: "points", value: points },
    { key: "stageWins", value: stageWins },
    { key: "prize", value: prizeWon },
  ];
  if (classicWins > 0) keys.push({ key: "classicWins", value: classicWins });
  return keys;
}

/**
 * #5390 · Mit holds klassiker-konge — ren opslags-derivation af
 * get_season_recap's team_classic_king ({team_id: {rider_id,firstname,
 * lastname,wins}}).
 *
 * IKKE (længere) et client-side match mod rytterens NUVÆRENDE team_id (se
 * CodeRabbit-fund 26/9, rettet i database/2026-09-26-5390-…sql): serveren
 * attribuerer allerede rytteren til holdet på RESULTATTIDSPUNKTET, samme
 * hold-tilskrivning som team_classic_wins — ellers kunne et hold vise "Team
 * classic king: X" for en rytter der reelt vandt sejrene på et ANDET hold
 * (og som siden blev solgt hertil), mens team_classic_wins samtidig
 * (korrekt) viste 0 for netop det hold.
 *
 * @param {Record<string, {rider_id:string, firstname:string, lastname:string, wins:number}>} [teamClassicKing]
 * @param {string|null} [myTeamId]
 * @returns {{riderId:string, name:string, wins:number}|null}
 */
export function pickMyClassicKing(teamClassicKing = {}, myTeamId = null) {
  if (!myTeamId) return null;
  const mine = teamClassicKing?.[myTeamId];
  if (!mine?.wins) return null;
  return { riderId: mine.rider_id, name: `${mine.firstname} ${mine.lastname}`, wins: mine.wins };
}

/**
 * Sæson-recap-highlights for ÉT hold — bygget UDELUKKENDE af data SeasonEndPage
 * allerede henter til andre formål (sæson-vinderne, standings, transaktioner,
 * og nu også #3402's dokumentar-facts), ingen nye tunge kald. Maks 3 punkter.
 *
 * #season-recap-polish (18/8, ejer-godkendt mockup): "0 highlights er
 * normaltilfældet" var IKKE godt nok — et midterfelt-hold fik en tom liste.
 * Rækkefølgen er nu en GARANTI-kæde, ikke bare tre uafhængige tjek: de tre
 * oprindelige (præmie → salg → etapekonge, division-/sæson-brede tal) prøves
 * først; hvis det ikke fylder 3 pladser, falder vi tilbage til holdets EGEN
 * dokumentar-facts (samme rå tal #3402-kortet allerede bruger) i fast
 * rækkefølge: bedste løbsdag (vendepunkt) → bedste enkeltresultat → tætteste
 * rival. Disse tre er UDEN division-/sæson-førerskabs-betingelse (facts er
 * allerede "MIT holds bedste", ikke "bedst i divisionen"), så de fylder
 * pladserne ud for langt de fleste hold — en 4. fallback (rival) er der
 * bevidst ikke, for et hold helt alene i sin division har reelt intet der
 * matcher "tætteste rival".
 *
 * @param {object} p
 * @param {string} p.myTeamId
 * @param {Array<{team_id:string}>} p.divisionStandings  KUN min egen division, denne sæson
 * @param {Record<string, number>} p.prizeByTeam  team_id -> sæson-præmie (allerede aggregeret)
 * @param {{amount:number, description?:string}|null} [p.myBiggestSale]  min STØRSTE transfer_in
 * @param {{riderId:string, name:string, wins:number}|null} [p.myStageKing]  min bedste
 *   etapevinder blandt sæsonens top-5 (findes ved at joine stage_kings mod riders.team_id)
 * @param {{riderId:string, name:string, wins:number}|null} [p.myClassicKing]  #5390 ·
 *   min bedste klassiker-vinder blandt sæsonens top-5 (se pickMyClassicKing ovenfor).
 *   Står lige efter stageKing — samme "rytter-highlight hvor etapesejre allerede
 *   vises"-plads, bare for klassikersejre.
 * @param {object|null} [p.documentaryFacts]  get_season_documentary_facts()-outputtet
 *   (samme nøgler som #3402's season_documentaries.facts: bestRaceDay/biggestResult/
 *   rival/myStanding) — kan ankomme SENERE end de øvrige args (egen async fetch,
 *   samme isolations-mønster som SeasonEndPage's loadDocumentary), derfor et
 *   selvstændigt, valgfrit argument i stedet for forudsat til stede.
 * @param {object|null} [p.boardVerdict]  #5753 · GET /api/board/verdict/:seasonId-svaret
 *   (egen best-effort fetch i SeasonEndPage). Står FØRST når det bærer en ægte dom
 *   (se isBoardVerdictShowable); ellers ignoreres det.
 * @returns {Array<{kind:"boardVerdict"|"prizeLeader"|"biggestSale"|"stageKing"|"classicKing"|"turningPoint"|"biggestResult"|"rival",
 *   amount?:number, wins?:number, name?:string, points?:number, race?:string, rider?:string,
 *   team?:string, gap?:number, ahead?:boolean, goalsMet?:number, goalsTotal?:number,
 *   confidenceBefore?:number|null, confidenceAfter?:number|null, chairman?:object|null,
 *   meetingAvailable?:boolean}>}
 */
export function pickRecapHighlights({
  myTeamId,
  divisionStandings = [],
  prizeByTeam = {},
  myBiggestSale = null,
  myStageKing = null,
  myClassicKing = null,
  documentaryFacts = null,
  boardVerdict = null,
} = {}) {
  const highlights = [];

  // #5753 (Mandat-launch B) · bestyrelsens dom står først: den er sæsonens
  // "karakter", resten er bedrifter. Den tager én af de 3 pladser (loftet er
  // uændret), så siden ikke bliver længere.
  if (isBoardVerdictShowable(boardVerdict)) {
    highlights.push({
      kind: "boardVerdict",
      goalsMet: boardVerdict.goalsMet,
      goalsTotal: boardVerdict.goalsTotal,
      confidenceBefore: boardVerdict.confidenceBefore ?? null,
      confidenceAfter: boardVerdict.confidenceAfter ?? null,
      chairman: boardVerdict.chairman ?? null,
      meetingAvailable: boardVerdict.meetingAvailable === true,
    });
  }

  // Division-scoped (ikke sæson-bred) — de fleste hold vil ALDRIG lede hele
  // sæsonen i præmie, men et hold der leder sin EGEN division er stadig en
  // ægte bedrift og gør highlighten relevant for langt flere hold.
  const divisionTop = (divisionStandings || []).reduce((top, s) => {
    const amount = prizeByTeam[s.team_id] || 0;
    return !top || amount > top.amount ? { teamId: s.team_id, amount } : top;
  }, null);
  if (divisionTop && divisionTop.teamId === myTeamId && divisionTop.amount > 0) {
    highlights.push({ kind: "prizeLeader", amount: divisionTop.amount });
  }

  if (myBiggestSale?.amount > 0) {
    highlights.push({ kind: "biggestSale", amount: myBiggestSale.amount, name: myBiggestSale.description });
  }

  if (myStageKing?.wins > 0) {
    highlights.push({ kind: "stageKing", wins: myStageKing.wins, name: myStageKing.name });
  }

  // #5390 · samme plads-logik som stageKing lige ovenfor, bare for klassikersejre.
  if (myClassicKing?.wins > 0) {
    highlights.push({ kind: "classicKing", wins: myClassicKing.wins, name: myClassicKing.name });
  }

  if (highlights.length < 3 && documentaryFacts) {
    const standingPoints = documentaryFacts.myStanding?.total_points ?? null;

    const bestRaceDay = documentaryFacts.bestRaceDay;
    if (highlights.length < 3 && bestRaceDay?.race_name && bestRaceDay?.total_points != null) {
      highlights.push({ kind: "turningPoint", points: bestRaceDay.total_points, race: bestRaceDay.race_name });
    }

    const biggestResult = documentaryFacts.biggestResult;
    if (highlights.length < 3 && biggestResult?.rider_name && biggestResult?.race_name) {
      highlights.push({ kind: "biggestResult", rider: biggestResult.rider_name, race: biggestResult.race_name });
    }

    const rival = documentaryFacts.rival;
    if (highlights.length < 3 && rival?.team_name && rival?.gap != null) {
      const ahead = standingPoints != null && standingPoints > rival.total_points;
      highlights.push({ kind: "rival", team: rival.team_name, gap: rival.gap, ahead });
    }
  }

  return highlights.slice(0, 3);
}
