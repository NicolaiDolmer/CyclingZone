// backend/lib/trainingDateSpans.js
// ============================================================
// #8914: aftenens loebsdags-spaend pr. division (#4847/#4846/#8719), flyttet UROERT ud af
// trainingDayCloseTrigger.js, saa kalendervagten (trainingCalendarGuard8914.js) og
// kalendergeneratoren kan genbruge SAMME funktion uden at traekke sweepens I/O-afhaengigheder
// med. trainingDayCloseTrigger.js re-eksporterer alt herfra; sweepen, "Traen nu" og
// prognosen er uaendrede.
//
// Ren: ingen DB, intet ur, ingen fil-I/O. Refs #8914 #8719 #4847 #4846
// ============================================================

import { TRAINING_RACE_DAY_CONFIG } from "./trainingRaceDayTick.js";

/**
 * Hvor mange loebsdage én kalenderdags sweep hoejst maa daekke pr. division.
 *
 * #4847 (ejer-regel 4, 18/9): en loebsdag UDEN loeb er en ren traeningsdag og skal
 * have sit tick. Den findes ikke i `race_stage_schedule`, saa den kan kun udledes af
 * HULLET mellem gaarsdagens sidste loebsdag og dagens (se `gameDaySpansByDivision`).
 * Med den jaevne pakning (#5267, 140/28) er spaendet normalt praecis datoens egne 5
 * loebsdage. Loftet her er en OPS-sikring, ikke et design-tal: har en division ligget
 * stille laenge (kalender-rebuild, frossen saeson, en sweep der ikke har koert i en
 * uge), maa én aften ikke pludselig skrive tyve loebsdage for hele bestanden.
 * Overskrides loftet, koeres de NYESTE loebsdage og resten rapporteres som
 * `skippedGameDays` — synligt, ikke tavst.
 *
 * Forlaengelsen paa saesonens sidste loebsdato (#4846) er IKKE et efterslaeb og kan
 * aldrig koste aftenens egne loebsdage en plads under loftet: den er alt-eller-intet
 * (se `gameDaySpansByDivision`).
 */
export const MAX_GAME_DAY_CATCH_UP = 8;

/**
 * Hoejst saa mange traeningsdage giver én kalenderdato pr. division (#8719, ejer-
 * beslutning 30/11, design A).
 *
 * Traeningen er bygget paa en fast dato-kontrakt: hele dato-registreringen og dens
 * commit/depart/quarantine-RPC'er kraever datoens PRAECISE antal loebsdage
 * (`TRAINING_RACE_DAY_CONFIG.raceDaysPerDate`). En saeson hvis kalender har flere
 * loebsdage end datoer x kontrakten, laegger de overskydende loebsdage paa de
 * foerste datoer. Uden et loft her fik de datoer et spaend den kontrakt afviser, og
 * baade aftenens sweep og "Traen nu" fejlede for alle menneskehold.
 *
 * Reglen: er datoens spaend laengere end kontrakten, springes datoens FOERSTE
 * loebsdag(e) over, saa de SENESTE beholdes. En loebsdag der springes over maa
 * aldrig have en etape for divisionen; har den det, kastes `TrainingDateSpanError`
 * i stedet for at droppe den tavst (se `gameDaySpansByDivision`).
 */
export const MAX_TRAINING_DAYS_PER_DATE = TRAINING_RACE_DAY_CONFIG.raceDaysPerDate;

/**
 * Datoens spaend ville springe en loebsdag MED en etape over (#8719). Kalenderen
 * bryder den antagelse design A hviler paa, og det skal ses (Sentry via kalderens
 * capture), ikke droppes tavst. Ops-tekst, ingen spillertekst.
 */
export class TrainingDateSpanError extends Error {
  constructor({ divisionId, droppedGameDays, stagedGameDays }) {
    super(
      `training date span: division ${divisionId} would skip race day(s) with a stage `
      + `(${stagedGameDays.join(", ")}); per-date cap ${MAX_TRAINING_DAYS_PER_DATE}, `
      + `dropped ${droppedGameDays.join(", ")}`,
    );
    this.name = "TrainingDateSpanError";
    this.code = "TRAINING_DATE_SPAN_STAGE_DROPPED";
    this.divisionId = divisionId;
    this.droppedGameDays = droppedGameDays;
    this.stagedGameDays = stagedGameDays;
  }
}

/**
 * "Divisionen har BEVISLIGT ingen loebsdag foer i dag" (#4846).
 *
 * Aksen er 0-baseret (CALENDAR_RULES §0b), saa "sidste loebsdag foer i dag var -1"
 * betyder at spaendet aabner paa loebsdag 0. Vaerdien er noget ANDET end `null`:
 * null er "ved det ikke" (query-fejl) og beholder fail-safen (kun dagens egne
 * loebsdage). Kun et VELLYKKET, tomt opslag giver denne vaerdi.
 */
export const NO_PRIOR_GAME_DAY = -1;

/**
 * PUR: divisions-id → dagens loebsdage, stigende.
 *
 * `game_day` LAESES (akse-faelden, CALENDAR_RULES §0). Raekker uden division eller
 * uden et endeligt game_day springes over — de kan ikke placeres paa en akse.
 *
 * @param {Array<{race_id: string, game_day: number}>} stageRows
 * @param {Map<string, string|null>} divisionByRace
 * @returns {Map<string, number[]>}
 */
export function gameDaysByDivision(stageRows, divisionByRace) {
  const byDivision = new Map();
  for (const row of stageRows ?? []) {
    const divisionId = divisionByRace.get(row.race_id) ?? null;
    if (!divisionId) continue;
    const gd = Number(row.game_day);
    if (!Number.isFinite(gd)) continue;
    if (!byDivision.has(divisionId)) byDivision.set(divisionId, new Set());
    byDivision.get(divisionId).add(gd);
  }
  const out = new Map();
  for (const [divisionId, set] of byDivision) {
    out.set(divisionId, [...set].sort((a, b) => a - b));
  }
  return out;
}


/**
 * PUR: divisions-id → ALLE loebsdage denne kalenderdag lukker, stigende.
 *
 * #4847, EJER-REGEL 4 (18/9): "Alle divisioner faar lige mange loebsdage; loebsdage
 * uden loeb er rene traeningsdage." `gameDaysByDivision` ovenfor ser kun de loebsdage
 * der HAR en etape i dag — en ren traeningsdag har ingen raekke i
 * `race_stage_schedule` og fik derfor intet tick. Det var ejerens tredje fund i denne
 * PR 18/9.
 *
 * LOESNINGEN ER AKSENS MONOTONI, ikke et gaet. `game_day` vokser monotont hen over
 * kalenderdatoerne inden for en division. Er divisionens sidste loebsdag FOER i dag
 * nr. P, og dagens hoejeste loebsdag med loeb nr. E, saa er HELE spaendet P+1..E
 * lukket i aften — og de af dem der ikke havde et loeb, er praecis de rene
 * traeningsdage. Ingen loebsdag udledes af `scheduled_at` (akse-faelden,
 * CALENDAR_RULES §0): baade P og E er LAESTE `race_stage_schedule.game_day`-vaerdier,
 * og `scheduled_at` bruges kun til at vaelge HVILKE raekker der er "foer i dag" og
 * "i dag".
 *
 * TRE KANTER (#4846 — ejerens laaste regel: PRAECIS 140 tickede loebsdage i hver
 * division, lige mange overalt):
 *   · SAESONENS FOERSTE LOEBSDATO. Pakkeren (#5267) lae­gger tomme loebsdage FORAN
 *     datoens foerste loeb, ogsaa paa loebsdag 0. Har divisionen BEVISLIGT ingen
 *     loebsdag foer i dag (prior = NO_PRIOR_GAME_DAY, et vellykket tomt opslag),
 *     starter spaendet derfor paa loebsdag 0. Er prior `null` (opslaget FEJLEDE),
 *     tickes kun dagens egne loebsdage: fail-safen opfinder aldrig en loebsdag paa
 *     et gaet, og i vaerste fald taber vi de tomme dage foran.
 *   · SAESONENS SIDSTE LOEBSDATO. Positionen EFTER aksens sidste loeb arver den sidste
 *     dato, saa de tomme loebsdage dér har ingen senere dato der kan lukke dem. Har
 *     divisionen ingen etaper efter i dag, forlaenges spaendet derfor til aksens sidste
 *     loebsdag (`axisEndByDivision`, = kalenderens eget saesonmaal - 1). Ukendt ⇒ ingen
 *     forlaengelse. Forlaengelsen er ALT-ELLER-INTET: kan hele aftenens spaend inkl.
 *     forlaengelsen ikke vaere under ops-loftet, kan forlaengelsen ikke bevises. Enten
 *     passer aksen ikke til maalet (kalenderen er pakket uden det eller med et andet),
 *     eller aftenen baerer et efterslaeb (en dato uden loeb foran i dag); loftet alene
 *     kan ikke skelne de to. Saa droppes forlaengelsen helt og rapporteres i
 *     `droppedExtensionGameDays`, og aftenen koerer praecis som uden forlaengelse. Paa
 *     sidste loebsdato kan de dage ikke hentes igen, men en loebsdag der maaske ikke
 *     findes tickes aldrig paa et gaet. Forlaengelsen kan dermed aldrig skubbe dagens
 *     egne loebsdage ud i `skippedGameDays` (diff-tjekket af PR #5608: med et arvet maal
 *     paa en kortere akse tikkede loftet 8 loebsdage der ikke fandtes og sprang dagens
 *     egne over).
 *     BEGRAENSNING: en akse der kun er LIDT kortere end maalet (forlaengelsen passer
 *     stadig under loftet) kan ikke skelnes fra en rigtig her — den pakkede akses laengde
 *     gemmes ikke, saa sweepen kender kun maalet. Det lukkes i kalenderen (en gate der
 *     kraever aksen = maalet i alle divisioner), ikke i traenings-lukningen.
 *   · Ingen loeb i divisionen i dag ⇒ INTET spaend. E er ukendt. I en kalender med
 *     eksakt kvote (§1b: hver dato baerer praecis `density` etaper) opstaar kanten
 *     ikke; ellers samles dagene op af naeste dato med loeb.
 *
 * @param {Array<{race_id: string, game_day: number}>} todaysStageRows
 * @param {Map<string, string|null>} divisionByRace
 * @param {Map<string, number|null>} priorMaxGameDayByDivision — hoejeste loebsdag
 *   FOER dagens doegn, pr. division. NO_PRIOR_GAME_DAY ⇒ saesonens foerste loebsdato;
 *   null/ukendt ⇒ fail-safe (kun dagens egne).
 * DATO-LOFTET (#8719, design A): hver kalenderdato giver hoejst `maxPerDate`
 *   traeningsdage. Er aftenens eget spaend (hullet + dagens loebsdage) laengere,
 *   springes de FOERSTE over og rapporteres i `perDateSkippedGameDays`; de seneste
 *   beholdes. Har en af dem en etape for divisionen, kastes `TrainingDateSpanError`
 *   (aldrig et tavst drop). Forlaengelsen (sidste loebsdato) taeller med under
 *   dato-loftet og er stadig alt-eller-intet. Spaend paa loftet eller kortere er
 *   uroerte.
 *
 * @param {{maxCatchUp?: number, maxPerDate?: number, axisEndByDivision?: Map<string, number|null>|null}} [opts]
 *   `axisEndByDivision` — aksens sidste loebsdag for de divisioner hvor i dag er den
 *   sidste loebsdato. Mangler/null ⇒ spaendet slutter paa dagens hoejeste loebsdag.
 *   `maxPerDate` — dato-loftet; default `MAX_TRAINING_DAYS_PER_DATE`.
 * @returns {Map<string, {gameDays: number[], skippedGameDays: number[], droppedExtensionGameDays: number[], perDateSkippedGameDays: number[]}>}
 */
export function gameDaySpansByDivision(
  todaysStageRows, divisionByRace, priorMaxGameDayByDivision,
  { maxCatchUp = MAX_GAME_DAY_CATCH_UP, maxPerDate = MAX_TRAINING_DAYS_PER_DATE, axisEndByDivision = null } = {},
) {
  const todaysByDivision = gameDaysByDivision(todaysStageRows, divisionByRace);
  const out = new Map();
  for (const [divisionId, todaysDays] of todaysByDivision) {
    if (!todaysDays.length) continue;
    const todaysLast = todaysDays[todaysDays.length - 1];
    // `Number(null)` er 0, ikke NaN — en division med UKENDT tidligere loebsdag ville
    // derfor blive laest som "sidste loebsdag var 0" og traekke hele spaendet fra
    // loebsdag 1 med. null/undefined skal vaere NaN her.
    const priorRaw = priorMaxGameDayByDivision?.get(divisionId);
    const prior = priorRaw === null || priorRaw === undefined ? NaN : Number(priorRaw);
    // Hullet aabner ved prior+1 (NO_PRIOR_GAME_DAY ⇒ loebsdag 0). `Math.min` mod dagens
    // foerste loebsdag holder spaendet korrekt ogsaa hvis prior af en eller anden grund
    // ligger EFTER dagens egne loebsdage (kalender-rebuild, omlagt schedule): saa falder
    // vi tilbage til dagens egne dage i stedet for at producere et tomt eller bagvendt
    // spaend. `Math.max(0, ...)`: aksen har ingen negative loebsdage.
    const start = Number.isFinite(prior)
      ? Math.max(0, Math.min(prior + 1, todaysDays[0]))
      : todaysDays[0];
    // Aftenens EGET spaend: hullet foran + dagens loebsdage.
    const uncappedCore = [];
    for (let gd = start; gd <= todaysLast; gd += 1) uncappedCore.push(gd);

    // #8719 dato-loftet: de FOERSTE loebsdage over loftet springes over, de seneste
    // beholdes. Hullet foran dagens foerste etape har per konstruktion ingen etape;
    // naar loftet ind i dagens egne etapedage, er kalenderen ikke som design A
    // forudsaetter, og saa fejler vi hoejt i stedet for at miste en loebsdag med loeb.
    const perDateExcess = Number.isFinite(maxPerDate) && uncappedCore.length > maxPerDate
      ? uncappedCore.length - maxPerDate
      : 0;
    const perDateSkippedGameDays = uncappedCore.slice(0, perDateExcess);
    if (perDateSkippedGameDays.length) {
      const staged = new Set(todaysDays);
      const stagedGameDays = perDateSkippedGameDays.filter((gd) => staged.has(gd));
      if (stagedGameDays.length) {
        throw new TrainingDateSpanError({ divisionId, droppedGameDays: perDateSkippedGameDays, stagedGameDays });
      }
    }
    let core = uncappedCore.slice(perDateExcess);

    // Forlaengelsen (saesonens sidste loebsdato). `Number(null)` er 0, ikke NaN — derfor
    // det eksplicitte null-tjek, ogsaa her. Kun FREM: en akse-ende der ligger foer dagens
    // egne loebsdage (kalender laengere end maalet) giver ingen forlaengelse — vi
    // afkorter aldrig dagens loebsdage.
    const axisEndRaw = axisEndByDivision?.get(divisionId);
    const axisEnd = axisEndRaw === null || axisEndRaw === undefined ? NaN : Number(axisEndRaw);
    const extension = [];
    if (Number.isFinite(axisEnd)) {
      for (let gd = todaysLast + 1; gd <= axisEnd; gd += 1) extension.push(gd);
    }
    // ALT-ELLER-INTET (se doc-blokken): forlaengelsen maa aldrig kunne fortraenge
    // aftenens egne loebsdage under loftet. Faar den ikke plads, droppes den synligt —
    // aarsagen (akse != maal eller efterslaeb) kan loftet ikke afgoere. #8719: dato-
    // loftet gaelder ogsaa her, saa forlaengelsen aldrig kan give datoen flere
    // traeningsdage end dato-kontrakten.
    const extensionRoom = Number.isFinite(maxPerDate) ? Math.min(maxCatchUp, maxPerDate) : maxCatchUp;
    // #9935: en division aabnet midt i saesonen, hvis foerste loeb ligger paa saesonens sidste dato.
    // Loftet har allerede skaaret i dage FOER divisionen fandtes, og de maa ikke fortraenge datoens
    // sidste dag: ellers faar holdet andre fem loebsdage end alle andre, og en rytter koebt fra en
    // anden division har allerede traenet den foerste af dem. Vinduet flyttes frem til aksens ende,
    // men aldrig forbi en af dagens etaper.
    const lead = core.length + extension.length - extensionRoom;
    if (prior === NO_PRIOR_GAME_DAY && perDateExcess > 0 && lead > 0 && lead < core.length && core[lead] <= todaysDays[0]) {
      perDateSkippedGameDays.push(...core.slice(0, lead));
      core = core.slice(lead);
    }
    const extensionFits = core.length + extension.length <= extensionRoom;
    const full = extensionFits ? [...core, ...extension] : core;
    const droppedExtensionGameDays = extensionFits ? [] : extension;

    // Ops-loft paa efterslaebet: koer de NYESTE, rapportér resten frem for at skrive
    // dem tavst.
    const skippedGameDays = full.length > maxCatchUp ? full.slice(0, full.length - maxCatchUp) : [];
    const gameDays = full.length > maxCatchUp ? full.slice(full.length - maxCatchUp) : full;
    out.set(divisionId, { gameDays, skippedGameDays, droppedExtensionGameDays, perDateSkippedGameDays });
  }
  return out;
}
