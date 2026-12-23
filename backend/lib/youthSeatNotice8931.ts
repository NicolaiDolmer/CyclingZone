// #8931: beskeden til managerhold, der står til at miste deres plads i ungdomsløbene i sæson 7.
// Samme regel som selve omlægningen: mindst seks ryttere i den nye sæson og ikke "Train only".
// Rene funktioner. Teksten og afsendelsen kræver hver sit ja fra ejeren, og tallene regnes ud lige før afsendelsen.
import { MIN_RACE_ENTRIES } from "./raceAutopick.js";
import { squadForSeason } from "./squads.js";
import { selectYouthSeats } from "./youthSeasonGroups8931.ts";
import { YOUTH_PLAN_SQUADS, youthTeamsForSeason, type YouthSeasonState } from "./youthSeasonState8931.ts";
import type { YouthSquad } from "./youthSeasonGroups8931.ts";

/** Fristen, som teksten nævner: lørdag 26. december kl. 17 dansk tid, samme øjeblik som sæsonskiftet. */
export const YOUTH_SEAT_DEADLINE = "2026-12-26T16:00:00.000Z";
export const YOUTH_SEAT_TARGET_SEASON = 7;

export interface SquadAtRisk {
  squad: YouthSquad;
  /** Ryttere i truppen næste sæson, hvis ingen flere kontrakter forlænges. */
  riders: number;
  /** Kontrakter, holdet selv kan forlænge, så rytteren tæller med: netop dem, teksten beskriver med alder og trup. */
  expiring: number;
  trainOnly: boolean;
  /**
   * Kontrakter viser også andre ryttere end dem, der tæller: forkert alder på truppen selv, eller rigtig alder på en trup,
   * der ikke tæller (fx seniortruppen). Så skal teksten nævne både alder og trup, ellers forlænges de forkerte.
   */
  aged: boolean;
  /** Nogle af dem, der tæller til U23, står på Juniorhold i dag. */
  onJunior: boolean;
}
export interface TeamAtRisk { teamId: string; squads: SquadAtRisk[] }

/**
 * Beskeden gælder kun efter reglen fra #9768: et startklart hold på "Train only" mister pladsen.
 * Er reglen ikke inde, får nogle hold en forkert besked.
 */
export function seatRuleProblem(select: typeof selectYouthSeats = selectYouthSeats): string | null {
  const team = { id: "prøve", isAi: false, poolId: 1, trainOnly: true, riders: MIN_RACE_ENTRIES, fillable: 0 };
  const { managersKept } = select({ teams: [team], strengths: new Map(), seats: 1, minStarters: MIN_RACE_ENTRIES, aiTarget: MIN_RACE_ENTRIES });
  return managersKept.length === 0 ? null : 'reglen om "Train only" (#9768) er ikke inde, så beskeden ville være forkert';
}

/** Managerhold med plads i dag, som ikke beholder den, hvis intet ændrer sig før skiftet. */
export function youthTeamsAtRisk(state: YouthSeasonState): TeamAtRisk[] {
  if (state.activeSeason >= state.targetSeason) throw new Error("Sæsonskiftet er sket, så beskeden er for sent på den");
  const { targetSeason } = state;
  // En købt rytter, der venter på levering, tæller hos køberen. Truppen blev sat ved købet. Køberen kan
  // først forlænge kontrakten, når han er leveret, så udløber den, tæller han slet ikke med.
  const riders = state.riders
    .filter((r) => r.pending_team_id === null || (r.contract_end_season ?? 0) >= targetSeason)
    .map((r) => (r.pending_team_id === null ? r : { ...r, team_id: r.pending_team_id, pending_team_id: null }));
  const byTeam = new Map<string, SquadAtRisk[]>();
  for (const squad of YOUTH_PLAN_SQUADS) {
    // Kun ryttere med truppens egen alder, for teksten nævner alderen.
    const ofAge = riders.filter((r) => squadForSeason(r.birthdate, targetSeason) === squad);
    const count = (list: typeof riders) => new Map(youthTeamsForSeason({ ...state, riders: list }, squad).map((t) => [t.id, t.riders]));
    const now = count(ofAge);
    const ifExtended = count(ofAge.map((r) => (r.contract_end_season === null ? r : { ...r, contract_end_season: Math.max(r.contract_end_season, targetSeason) })));
    for (const team of youthTeamsForSeason({ ...state, riders }, squad)) {
      if (team.isAi || team.poolId === null) continue;
      if (team.riders >= MIN_RACE_ENTRIES && !team.trainOnly) continue;
      const own = state.riders.filter((r) => r.team_id === team.id && r.pending_team_id === null && r.is_retired !== true && !state.leavingIds.has(r.id));
      const fits = (r: (typeof own)[number]) => squadForSeason(r.birthdate, targetSeason) === squad;
      const onJunior = squad === "u23" && own.some((r) => r.squad === "junior" && fits(r));
      const risk = {
        squad, riders: team.riders, expiring: (ifExtended.get(team.id) ?? 0) - (now.get(team.id) ?? 0), trainOnly: team.trainOnly,
        aged: onJunior || own.some((r) => (r.squad === squad) !== fits(r)), onJunior,
      };
      byTeam.set(team.id, [...(byTeam.get(team.id) ?? []), risk]);
    }
  }
  return [...byTeam].map(([teamId, squads]) => ({ teamId, squads })).sort((a, b) => (a.teamId < b.teamId ? -1 : 1));
}

type Language = "en" | "da" | "fr" | "es" | "nl";
/** Navnene er ordret dem, spilleren ser på skærmen. Prøven holder dem op mod spillets sprogfiler. */
export interface ScreenWords { myTeam: string; contracts: string; junior: string; u23: string; races: string; enterRaces: string; trainOnly: string; moveSquad: string }
export const SCREEN_WORDS: Readonly<Record<Language, ScreenWords>> = Object.freeze({
  en: { myTeam: "My Team", contracts: "Contracts", junior: "Junior team", u23: "U23 team", races: "Races", enterRaces: "Enter races", trainOnly: "Train only", moveSquad: "Move squad" },
  da: { myTeam: "Mit Hold", contracts: "Kontrakter", junior: "Juniorhold", u23: "U23-hold", races: "Løb", enterRaces: "Kør løb", trainOnly: "Kun træning", moveSquad: "Flyt trup" },
  fr: { myTeam: "Mon équipe", contracts: "Contrats", junior: "Équipe juniors", u23: "Équipe U23", races: "Courses", enterRaces: "Engager en course", trainOnly: "Entraînement uniquement", moveSquad: "Changer d'effectif" },
  es: { myTeam: "Mi equipo", contracts: "Contratos", junior: "Equipo júnior", u23: "Equipo sub-23", races: "Carreras", enterRaces: "Participar en carreras", trainOnly: "Solo entrenar", moveSquad: "Cambiar de plantilla" },
  nl: { myTeam: "Mijn team", contracts: "Contracten", junior: "Juniorenteam", u23: "U23-team", races: "Koersen", enterRaces: "Aan koersen deelnemen", trainOnly: "Alleen trainen", moveSquad: "Selectie wisselen" },
});

type RacesOf = YouthSquad | "both";
interface Copy {
  title: Record<RacesOf, string>;
  /** "Vil du køre juniorløb i sæson 7". Alderen er den, spillet viser nu: 17 er junior i sæson 7, 18 til 21 er U23. */
  want: Record<YouthSquad, string>;
  need: Record<YouthSquad, string>;
  needAged: Record<YouthSquad, string>;
  mustRace: string;
  /** Hvad holdet har tilbage. Er `expiring` over 0, er det på grund af kontrakter, holdet selv kan forlænge. */
  left: (riders: number, expiring: number) => string;
  /** Uden stort begyndelsesbogstav og punktum. `count` af `expiring` kontrakter skal forlænges. `from` er truppen, når alderen nævnes. */
  extend: (count: number, expiring: number, from: string | null) => string;
  fromSquad: (page: string) => string;
  fromEither: string;
  sign: (count: number, squad: YouthSquad) => string;
  setRaces: (page: string) => string;
  and: string;
  /** Hænges på handlingen, når beskeden gælder én trup. */
  by: string;
  /** Egen sætning, når beskeden gælder begge trupper. */
  byBoth: string;
  alsoTrainOnly: (page: string) => string;
  onJunior: string;
  onSenior: string;
  contractPast: string;
  onlyTrain: string;
}
const W = SCREEN_WORDS;
const COPY: Readonly<Record<Language, Copy>> = Object.freeze({
  en: {
    title: { junior: "You are about to lose your place in the junior races", u23: "You are about to lose your place in the U23 races", both: "You are about to lose your place in the junior and U23 races" },
    want: { junior: "If you want to ride junior races in season 7", u23: "If you want to ride U23 races in season 7" },
    need: { junior: "you need at least 6 juniors", u23: "you need at least 6 U23 riders" },
    needAged: { junior: "you need at least 6 juniors who are 17 or younger now", u23: "you need at least 6 U23 riders who are 18 to 21 now" },
    mustRace: `your team must be set to ${W.en.enterRaces}. It is set to ${W.en.trainOnly} now.`,
    left: (n, x) => `You will ${n === 0 ? "have none" : `only have ${n}`} left after the season change${x === 0 ? "" : x === 1 ? ", because 1 contract expires" : `, because ${x} contracts expire`}.`,
    extend: (n, x, from) => `extend ${from ? (x === 1 ? `the rider of that age ${from}` : n === x ? `${n === 2 ? "both" : `all ${n}`} riders of that age ${from}` : `at least ${n} ${n === 1 ? "rider" : "riders"} of that age ${from}`) : x === 1 ? "it" : n === x ? (n === 2 ? "both of them" : "all of them") : `at least ${n} of them`} under ${W.en.contracts} on ${W.en.myTeam}`,
    fromSquad: (page) => `from your ${page}`,
    fromEither: `from your ${W.en.u23} or ${W.en.junior}`,
    sign: (n, squad) => `sign at least ${n} new ${squad === "junior" ? (n === 1 ? "junior" : "juniors") : `U23 ${n === 1 ? "rider" : "riders"}`}`,
    setRaces: (page) => `open ${page} and set ${W.en.races} to ${W.en.enterRaces}`,
    and: " and ",
    by: " before Saturday 26 December at 17:00 Danish time, or another team gets the place",
    byBoth: "Do this before Saturday 26 December at 17:00 Danish time, or other teams get the places.",
    alsoTrainOnly: (page) => `Your team is also set to ${W.en.trainOnly}, so open ${page} and set ${W.en.races} to ${W.en.enterRaces}.`,
    onJunior: `Riders of that age on your ${W.en.junior} count too.`,
    onSenior: `Young riders on your senior squad only count once you move them down with ${W.en.moveSquad}.`,
    contractPast: "Every rider needs a contract that runs past season 6.",
    onlyTrain: "If you only want to train, you don't need to do anything.",
  },
  da: {
    title: { junior: "Du er ved at miste din plads i juniorløbene", u23: "Du er ved at miste din plads i U23-løbene", both: "Du er ved at miste din plads i junior- og U23-løbene" },
    want: { junior: "Vil du køre juniorløb i sæson 7", u23: "Vil du køre U23-løb i sæson 7" },
    need: { junior: "skal du have mindst 6 juniorer", u23: "skal du have mindst 6 U23-ryttere" },
    needAged: { junior: "skal du have mindst 6 juniorer, der er højst 17 år nu", u23: "skal du have mindst 6 U23-ryttere, der er 18 til 21 år nu" },
    mustRace: `skal dit hold stå på ${W.da.enterRaces}. Nu står det på ${W.da.trainOnly}.`,
    left: (n, x) => `Du har ${n === 0 ? "ingen" : `kun ${n}`} tilbage efter sæsonskiftet${x === 0 ? "" : x === 1 ? ", fordi 1 kontrakt udløber" : `, fordi ${x} kontrakter udløber`}.`,
    extend: (n, x, from) => `forlæng ${from ? (x === 1 ? `rytteren i den alder ${from}` : n === x ? `${n === 2 ? "begge" : `alle ${n}`} ryttere i den alder ${from}` : `mindst ${n} ${n === 1 ? "rytter" : "ryttere"} i den alder ${from}`) : x === 1 ? "den" : n === x ? (n === 2 ? "dem begge" : "dem alle") : `mindst ${n} af dem`} under ${W.da.contracts} på ${W.da.myTeam}`,
    fromSquad: (page) => `fra dit ${page}`,
    fromEither: `fra dit ${W.da.u23} eller ${W.da.junior}`,
    sign: (n, squad) => `hent mindst ${n} ${n === 1 ? "ny" : "nye"} ${squad === "junior" ? (n === 1 ? "junior" : "juniorer") : `U23-${n === 1 ? "rytter" : "ryttere"}`}`,
    setRaces: (page) => `åbn ${page}, og sæt ${W.da.races} til ${W.da.enterRaces}`,
    and: ", og ",
    by: " inden lørdag 26. december kl. 17, ellers får et andet hold pladsen",
    byBoth: "Gør det inden lørdag 26. december kl. 17, ellers får andre hold pladserne.",
    alsoTrainOnly: (page) => `Dit hold står også på ${W.da.trainOnly}, så åbn ${page}, og sæt ${W.da.races} til ${W.da.enterRaces}.`,
    onJunior: `Ryttere i den alder på dit ${W.da.junior} tæller også med.`,
    onSenior: `Unge ryttere på din seniortrup tæller først med, når du flytter dem ned med ${W.da.moveSquad}.`,
    contractPast: "Hver rytter skal have en kontrakt, der rækker ud over sæson 6.",
    onlyTrain: "Vil du kun træne, skal du ikke gøre noget.",
  },
  fr: {
    title: { junior: "Tu vas perdre ta place dans les courses juniors", u23: "Tu vas perdre ta place dans les courses U23", both: "Tu vas perdre ta place dans les courses juniors et U23" },
    want: { junior: "Si tu veux courir les courses juniors en saison 7", u23: "Si tu veux courir les courses U23 en saison 7" },
    need: { junior: "il te faut au moins 6 juniors", u23: "il te faut au moins 6 coureurs U23" },
    needAged: { junior: "il te faut au moins 6 juniors qui ont 17 ans ou moins aujourd'hui", u23: "il te faut au moins 6 coureurs U23 qui ont de 18 à 21 ans aujourd'hui" },
    mustRace: `ton équipe doit être réglée sur ${W.fr.enterRaces}. Elle est réglée sur ${W.fr.trainOnly} pour le moment.`,
    left: (n, x) => `Il ne t'en restera ${n === 0 ? "aucun" : `que ${n}`} après le changement de saison${x === 0 ? "" : x === 1 ? ", car 1 contrat expire" : `, car ${x} contrats expirent`}.`,
    extend: (n, x, from) => `${from ? (x === 1 ? `prolonge le coureur de cet âge ${from}` : n === x ? `prolonge les ${n} coureurs de cet âge ${from}` : `prolonge au moins ${n} ${n === 1 ? "coureur" : "coureurs"} de cet âge ${from}`) : x === 1 ? "prolonge-le" : n === x ? "prolonge-les tous" : `prolonges-en au moins ${n}`} sous ${W.fr.contracts} dans ${W.fr.myTeam}`,
    fromSquad: (page) => `dans ton ${page}`,
    fromEither: `dans ton ${W.fr.u23} ou ton ${W.fr.junior}`,
    sign: (n, squad) => `recrute au moins ${n} ${n === 1 ? "nouveau" : "nouveaux"} ${squad === "junior" ? (n === 1 ? "junior" : "juniors") : `${n === 1 ? "coureur" : "coureurs"} U23`}`,
    setRaces: (page) => `ouvre ${page} et règle ${W.fr.races} sur ${W.fr.enterRaces}`,
    and: " et ",
    by: " avant le samedi 26 décembre à 17 h, heure danoise, sinon une autre équipe prend la place",
    byBoth: "Fais-le avant le samedi 26 décembre à 17 h, heure danoise, sinon d'autres équipes prennent les places.",
    alsoTrainOnly: (page) => `Ton équipe est aussi réglée sur ${W.fr.trainOnly}, alors ouvre ${page} et règle ${W.fr.races} sur ${W.fr.enterRaces}.`,
    onJunior: `Les coureurs de cet âge dans ton ${W.fr.junior} comptent aussi.`,
    onSenior: `Les jeunes coureurs de ton effectif senior ne comptent que si tu les fais descendre avec ${W.fr.moveSquad}.`,
    contractPast: "Chaque coureur doit avoir un contrat qui va au-delà de la saison 6.",
    onlyTrain: "Si tu veux seulement t'entraîner, tu n'as rien à faire.",
  },
  es: {
    title: { junior: "Estás a punto de perder tu plaza en las carreras júnior", u23: "Estás a punto de perder tu plaza en las carreras sub-23", both: "Estás a punto de perder tu plaza en las carreras júnior y sub-23" },
    want: { junior: "Si quieres correr carreras júnior en la temporada 7", u23: "Si quieres correr carreras sub-23 en la temporada 7" },
    need: { junior: "necesitas al menos 6 júniors", u23: "necesitas al menos 6 ciclistas sub-23" },
    needAged: { junior: "necesitas al menos 6 júniors que tengan ahora 17 años o menos", u23: "necesitas al menos 6 ciclistas sub-23 que tengan ahora de 18 a 21 años" },
    mustRace: `tu equipo debe tener puesto ${W.es.enterRaces}. Ahora tiene puesto ${W.es.trainOnly}.`,
    left: (n, x) => `${n === 0 ? "No te quedará ninguno" : `Solo te ${n === 1 ? "quedará" : "quedarán"} ${n}`} después del cambio de temporada${x === 0 ? "" : x === 1 ? ", porque caduca 1 contrato" : `, porque caducan ${x} contratos`}.`,
    extend: (n, x, from) => `${from ? (x === 1 ? `renueva al ciclista de esa edad ${from}` : n === x ? `renueva a los ${n} ciclistas de esa edad ${from}` : `renueva al menos a ${n} ${n === 1 ? "ciclista" : "ciclistas"} de esa edad ${from}`) : x === 1 ? "renuévalo" : n === x ? "renuévalos todos" : `renueva al menos ${n}`} en ${W.es.contracts}, dentro de ${W.es.myTeam},`,
    fromSquad: (page) => `de tu ${page}`,
    fromEither: `de tu ${W.es.u23} o tu ${W.es.junior}`,
    sign: (n, squad) => `ficha al menos a ${n} ${squad === "junior" ? (n === 1 ? "júnior nuevo" : "júniors nuevos") : (n === 1 ? "ciclista sub-23 nuevo" : "ciclistas sub-23 nuevos")}`,
    setRaces: (page) => `abre ${page} y cambia ${W.es.races} a ${W.es.enterRaces}`,
    and: " y ",
    by: " antes del sábado 26 de diciembre a las 17:00, hora danesa, o la plaza será para otro equipo",
    byBoth: "Hazlo antes del sábado 26 de diciembre a las 17:00, hora danesa, o las plazas serán para otros equipos.",
    alsoTrainOnly: (page) => `Tu equipo también tiene puesto ${W.es.trainOnly}, así que abre ${page} y cambia ${W.es.races} a ${W.es.enterRaces}.`,
    onJunior: `Los ciclistas de esa edad de tu ${W.es.junior} también cuentan.`,
    onSenior: `Los ciclistas jóvenes de tu plantilla sénior solo cuentan si los bajas con ${W.es.moveSquad}.`,
    contractPast: "Cada ciclista necesita un contrato que vaya más allá de la temporada 6.",
    onlyTrain: "Si solo quieres entrenar, no tienes que hacer nada.",
  },
  nl: {
    title: { junior: "Je staat op het punt je plaats in de juniorenkoersen te verliezen", u23: "Je staat op het punt je plaats in de U23-koersen te verliezen", both: "Je staat op het punt je plaats in de junioren- en U23-koersen te verliezen" },
    want: { junior: "Wil je in seizoen 7 juniorenkoersen rijden", u23: "Wil je in seizoen 7 U23-koersen rijden" },
    need: { junior: "dan heb je minstens 6 junioren nodig", u23: "dan heb je minstens 6 U23-renners nodig" },
    needAged: { junior: "dan heb je minstens 6 junioren nodig die nu 17 jaar of jonger zijn", u23: "dan heb je minstens 6 U23-renners nodig die nu 18 tot en met 21 jaar zijn" },
    mustRace: `dan moet je team op ${W.nl.enterRaces} staan. Nu staat het op ${W.nl.trainOnly}.`,
    left: (n, x) => `Na de seizoenswissel heb je er ${n === 0 ? "geen" : `nog maar ${n}`} over${x === 0 ? "" : x === 1 ? ", omdat 1 contract afloopt" : `, omdat ${x} contracten aflopen`}.`,
    extend: (n, x, from) => `verleng ${from ? (x === 1 ? `de renner van die leeftijd ${from}` : n === x ? `${n === 2 ? "beide" : `alle ${n}`} renners van die leeftijd ${from}` : `minstens ${n} ${n === 1 ? "renner" : "renners"} van die leeftijd ${from}`) : x === 1 ? "het" : n === x ? (n === 2 ? "ze allebei" : "ze allemaal") : `er minstens ${n}`} onder ${W.nl.contracts} bij ${W.nl.myTeam}`,
    fromSquad: (page) => `uit je ${page}`,
    fromEither: `uit je ${W.nl.u23} of ${W.nl.junior}`,
    sign: (n, squad) => `trek minstens ${n} nieuwe ${squad === "junior" ? (n === 1 ? "junior" : "junioren") : `U23-${n === 1 ? "renner" : "renners"}`} aan`,
    setRaces: (page) => `open ${page} en zet ${W.nl.races} op ${W.nl.enterRaces}`,
    and: " en ",
    by: " vóór zaterdag 26 december om 17.00 uur Deense tijd, anders krijgt een ander team de plaats",
    byBoth: "Doe dit vóór zaterdag 26 december om 17.00 uur Deense tijd, anders krijgen andere teams de plaatsen.",
    alsoTrainOnly: (page) => `Je team staat ook op ${W.nl.trainOnly}, dus open ${page} en zet ${W.nl.races} op ${W.nl.enterRaces}.`,
    onJunior: `Renners van die leeftijd in je ${W.nl.junior} tellen ook mee.`,
    onSenior: `Jonge renners in je seniorenselectie tellen pas mee als je ze verplaatst met ${W.nl.moveSquad}.`,
    contractPast: "Elke renner heeft een contract nodig dat na seizoen 6 doorloopt.",
    onlyTrain: "Wil je alleen trainen, dan hoef je niets te doen.",
  },
});

const sentence = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}.`;

function squadText(copy: Copy, words: ScreenWords, { squad, riders, expiring, trainOnly, aged, onJunior }: SquadAtRisk, by: string): string {
  const missing = MIN_RACE_ENTRIES - riders, page = words[squad];
  // Holdet har ryttere nok og skal kun skifte tilbage til løb. Så nævnes ingen ryttere.
  if (missing <= 0) return `${copy.want[squad]}, ${copy.mustRace} ${sentence(copy.setRaces(page) + by)}`;
  const toExtend = Math.min(expiring, missing), toSign = missing - toExtend;
  // Den, der skal hente ryttere, skal altid kende alderen.
  const withAge = aged || toSign > 0;
  const actions = [...(toExtend > 0 ? [copy.extend(toExtend, expiring, withAge ? (onJunior ? copy.fromEither : copy.fromSquad(page)) : null)] : []), ...(toSign > 0 ? [copy.sign(toSign, squad)] : [])];
  return [
    `${copy.want[squad]}, ${(withAge ? copy.needAged : copy.need)[squad]}.`,
    copy.left(riders, expiring),
    sentence(actions.join(copy.and) + by).replace(/,\./, "."),
    // Skal holdet forlænge, er Juniorhold allerede nævnt.
    ...(onJunior && toExtend === 0 ? [copy.onJunior] : []),
    ...(trainOnly ? [copy.alsoTrainOnly(page)] : []),
  ].join(" ");
}

/** Én besked pr. hold på spillerens eget sprog, også når begge trupper er ramt. Ukendt sprog får engelsk. */
export function buildYouthSeatNotice(squads: readonly SquadAtRisk[], language: string | null): { title: string; message: string } {
  if (squads.length === 0) throw new Error("Ingen trup at skrive om");
  const key: Language = language !== null && Object.hasOwn(COPY, language) ? language as Language : "en";
  const copy = COPY[key], both = squads.length > 1;
  // En rytter købt af et andet hold lander på seniortruppen (transferExecution.js, auctionFinalization.js), så den,
  // der skal hente ryttere, får det altid at vide. Én gang, også når begge trupper mangler.
  const signing = squads.some((s) => s.riders + s.expiring < MIN_RACE_ENTRIES);
  const rest = [...(both ? [copy.byBoth] : []), ...(signing ? [`${copy.onSenior} ${copy.contractPast}`] : []), copy.onlyTrain];
  // Indbakken viser ikke linjeskift for denne type, så teksten er skrevet til at blive læst i ét stræk.
  return {
    title: copy.title[both ? "both" : squads[0].squad],
    message: [...squads.map((risk) => squadText(copy, SCREEN_WORDS[key], risk, both ? "" : copy.by)), ...rest].join(both ? "\n\n" : " "),
  };
}
