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
      const risk = { squad, riders: team.riders, expiring: (ifExtended.get(team.id) ?? 0) - (now.get(team.id) ?? 0), trainOnly: team.trainOnly };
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
  intro: string;
  deadline: string;
  label: Record<YouthSquad, string>;
  /** Alderen, som spillet viser den nu. Ved skiftet bliver alle et år ældre: 17 er junior, 18-21 er U23. */
  ages: Record<YouthSquad, string>;
  /** Dem, der tæller i truppen næste sæson: alderen og de hold, de står på nu. Seniortruppen tæller ikke. */
  one: Record<YouthSquad, string>;
  many: Record<YouthSquad, string>;
  switchToRaces: (page: string) => string;
  have: (riders: number) => string;
  /** Det er nok at forlænge: `expiring` kontrakter udløber, og mindst `missing` skal forlænges. */
  extendEnough: (have: string, expiring: number, missing: number, who: string) => string;
  need: (have: string, missing: number) => string;
  extendSome: (expiring: number, who: string) => string;
  findRiders: (ages: string, also: boolean, page: string) => string;
  alsoTrainOnly: (page: string) => string;
}
const W = SCREEN_WORDS;
const COPY: Readonly<Record<Language, Copy>> = Object.freeze({
  en: {
    title: { junior: "You are about to lose your place in the junior races", u23: "You are about to lose your place in the U23 races", both: "You are about to lose your place in the junior and U23 races" },
    intro: `In season 7, a team needs at least 6 riders and must be set to ${W.en.enterRaces} to keep its place.`,
    deadline: "The deadline is Saturday 26 December at 17:00 Danish time. After that, another team takes the place. If you are happy to train only, you don't need to do anything.",
    label: { junior: "Junior:", u23: "U23:" }, ages: { junior: "aged 17 or younger", u23: "aged 18 to 21" },
    one: { junior: `a rider aged 17 or younger on your ${W.en.junior}`, u23: `a rider aged 18 to 21 on your ${W.en.junior} or ${W.en.u23}` },
    many: { junior: `riders aged 17 or younger on your ${W.en.junior}`, u23: `riders aged 18 to 21 on your ${W.en.junior} and ${W.en.u23}` },
    switchToRaces: (page) => `your team is set to ${W.en.trainOnly}. Open ${page} and set ${W.en.races} to ${W.en.enterRaces}.`,
    have: (n) => `you will have ${n === 0 ? "no riders" : n === 1 ? "1 rider" : `${n} riders`}`,
    extendEnough: (have, n, missing, who) => `${have}, because ${n === 1 ? "1 contract expires" : `${n} contracts expire`} for ${who}. Extend ${n === 1 ? "it" : n === missing ? "all of them" : `at least ${missing} of them`} under ${W.en.contracts} on ${W.en.myTeam}.`,
    need: (have, missing) => `${have}, so you need ${missing} more.`,
    extendSome: (n, who) => `${n === 1 ? "1 contract expires" : `${n} contracts expire`} for ${who}, and you can extend ${n === 1 ? "it" : "them"} under ${W.en.contracts} on ${W.en.myTeam}.`,
    findRiders: (ages, also, page) => `You can ${also ? "also " : ""}sign riders ${ages}. If their contract expires at the end of season 6, extend it too. Riders of that age on your senior squad only count once you move them to your ${page} with ${W.en.moveSquad}.`,
    alsoTrainOnly: (page) => `Your team is also set to ${W.en.trainOnly}. Open ${page} and set ${W.en.races} to ${W.en.enterRaces}.`,
  },
  da: {
    title: { junior: "Du er ved at miste din plads i juniorløbene", u23: "Du er ved at miste din plads i U23-løbene", both: "Du er ved at miste din plads i junior- og U23-løbene" },
    intro: `I sæson 7 skal et hold have mindst 6 ryttere og stå på ${W.da.enterRaces} for at beholde sin plads.`,
    deadline: "Fristen er lørdag 26. december kl. 17. Derefter overtager et andet hold pladsen. Vil du hellere kun træne, skal du ikke gøre noget.",
    label: { junior: "Junior:", u23: "U23:" }, ages: { junior: "på højst 17 år", u23: "på 18 til 21 år" },
    one: { junior: `en rytter på højst 17 år på dit ${W.da.junior}`, u23: `en rytter på 18 til 21 år på dit ${W.da.junior} eller ${W.da.u23}` },
    many: { junior: `ryttere på højst 17 år på dit ${W.da.junior}`, u23: `ryttere på 18 til 21 år på dit ${W.da.junior} og ${W.da.u23}` },
    switchToRaces: (page) => `dit hold står på ${W.da.trainOnly}. Åbn ${page}, og sæt ${W.da.races} til ${W.da.enterRaces}.`,
    have: (n) => `du får ${n === 0 ? "ingen ryttere" : n === 1 ? "1 rytter" : `${n} ryttere`}`,
    extendEnough: (have, n, missing, who) => `${have}, fordi ${n === 1 ? "1 kontrakt udløber" : `${n} kontrakter udløber`} for ${who}. Forlæng ${n === 1 ? "den" : n === missing ? "dem alle" : `mindst ${missing} af dem`} under ${W.da.contracts} på ${W.da.myTeam}.`,
    need: (have, missing) => `${have}, så du mangler ${missing}.`,
    extendSome: (n, who) => `${n === 1 ? "1 kontrakt udløber" : `${n} kontrakter udløber`} for ${who}, og du kan forlænge ${n === 1 ? "den" : "dem"} under ${W.da.contracts} på ${W.da.myTeam}.`,
    findRiders: (ages, also, page) => `Du kan ${also ? "også " : ""}hente ryttere ${ages}. Udløber kontrakten efter sæson 6, skal du også forlænge den. Ryttere i den alder på din seniortrup tæller først med, når du flytter dem til dit ${page} med ${W.da.moveSquad}.`,
    alsoTrainOnly: (page) => `Dit hold står også på ${W.da.trainOnly}. Åbn ${page}, og sæt ${W.da.races} til ${W.da.enterRaces}.`,
  },
  fr: {
    title: { junior: "Tu vas perdre ta place dans les courses juniors", u23: "Tu vas perdre ta place dans les courses U23", both: "Tu vas perdre ta place dans les courses juniors et U23" },
    intro: `En saison 7, une équipe doit avoir au moins 6 coureurs et être réglée sur ${W.fr.enterRaces} pour garder sa place.`,
    deadline: "La date limite est le samedi 26 décembre à 17 h, heure danoise. Ensuite, une autre équipe prend la place. Si l'entraînement te suffit, tu n'as rien à faire.",
    label: { junior: "Juniors :", u23: "U23 :" }, ages: { junior: "de 17 ans ou moins", u23: "de 18 à 21 ans" },
    one: { junior: `d'un coureur de 17 ans ou moins de ton ${W.fr.junior}`, u23: `d'un coureur de 18 à 21 ans de ton ${W.fr.junior} ou ${W.fr.u23}` },
    many: { junior: `coureurs de 17 ans ou moins de ton ${W.fr.junior}`, u23: `coureurs de 18 à 21 ans de ton ${W.fr.junior} et ${W.fr.u23}` },
    switchToRaces: (page) => `ton équipe est réglée sur ${W.fr.trainOnly}. Ouvre ${page} et règle ${W.fr.races} sur ${W.fr.enterRaces}.`,
    have: (n) => n === 0 ? "tu n'auras aucun coureur" : `tu auras ${n === 1 ? "1 coureur" : `${n} coureurs`}`,
    extendEnough: (have, n, missing, who) => `${have}, car ${n === 1 ? `le contrat ${who} expire` : `les contrats de ${n} ${who} expirent`}. ${n === 1 ? "Prolonge-le" : n === missing ? "Prolonge-les tous" : `Prolonge-en au moins ${missing}`} sous ${W.fr.contracts} dans ${W.fr.myTeam}.`,
    need: (have, missing) => `${have}, il t'en manque donc ${missing}.`,
    extendSome: (n, who) => `${n === 1 ? `Le contrat ${who} expire, et tu peux le prolonger` : `Les contrats de ${n} ${who} expirent, et tu peux les prolonger`} sous ${W.fr.contracts} dans ${W.fr.myTeam}.`,
    findRiders: (ages, also, page) => `Tu peux ${also ? "aussi " : ""}recruter des coureurs ${ages}. Si leur contrat expire à la fin de la saison 6, prolonge-le aussi. Les coureurs de cet âge dans ton effectif senior ne comptent que si tu les déplaces vers ton ${page} avec ${W.fr.moveSquad}.`,
    alsoTrainOnly: (page) => `Ton équipe est aussi réglée sur ${W.fr.trainOnly}. Ouvre ${page} et règle ${W.fr.races} sur ${W.fr.enterRaces}.`,
  },
  es: {
    title: { junior: "Estás a punto de perder tu plaza en las carreras júnior", u23: "Estás a punto de perder tu plaza en las carreras sub-23", both: "Estás a punto de perder tu plaza en las carreras júnior y sub-23" },
    intro: `En la temporada 7, un equipo necesita al menos 6 ciclistas y tener puesto ${W.es.enterRaces} para conservar su plaza.`,
    deadline: "El plazo termina el sábado 26 de diciembre a las 17:00, hora danesa. Después, otro equipo ocupa la plaza. Si te basta con entrenar, no tienes que hacer nada.",
    label: { junior: "Júnior:", u23: "Sub-23:" }, ages: { junior: "de 17 años o menos", u23: "de 18 a 21 años" },
    one: { junior: `un ciclista de 17 años o menos de tu ${W.es.junior}`, u23: `un ciclista de 18 a 21 años de tu ${W.es.junior} o ${W.es.u23}` },
    many: { junior: `ciclistas de 17 años o menos de tu ${W.es.junior}`, u23: `ciclistas de 18 a 21 años de tu ${W.es.junior} y ${W.es.u23}` },
    switchToRaces: (page) => `tu equipo tiene puesto ${W.es.trainOnly}. Abre ${page} y cambia ${W.es.races} a ${W.es.enterRaces}.`,
    have: (n) => n === 0 ? "no tendrás ningún ciclista" : `tendrás ${n === 1 ? "1 ciclista" : `${n} ciclistas`}`,
    extendEnough: (have, n, missing, who) => `${have}, porque ${n === 1 ? "caduca 1 contrato" : `caducan ${n} contratos`} de ${who}. ${n === 1 ? "Renuévalo" : n === missing ? "Renuévalos todos" : `Renueva al menos ${missing}`} en ${W.es.contracts}, dentro de ${W.es.myTeam}.`,
    need: (have, missing) => `${have}, así que te ${missing === 1 ? "falta" : "faltan"} ${missing}.`,
    extendSome: (n, who) => `${n === 1 ? "Caduca 1 contrato" : `Caducan ${n} contratos`} de ${who}, y puedes ${n === 1 ? "renovarlo" : "renovarlos"} en ${W.es.contracts}, dentro de ${W.es.myTeam}.`,
    findRiders: (ages, also, page) => `${also ? "También puedes" : "Puedes"} fichar ciclistas ${ages}. Si su contrato caduca al final de la temporada 6, renuévalo también. Los ciclistas de esa edad de tu plantilla sénior solo cuentan si los mueves a tu ${page} con ${W.es.moveSquad}.`,
    alsoTrainOnly: (page) => `Tu equipo también tiene puesto ${W.es.trainOnly}. Abre ${page} y cambia ${W.es.races} a ${W.es.enterRaces}.`,
  },
  nl: {
    title: { junior: "Je staat op het punt je plaats in de juniorenkoersen te verliezen", u23: "Je staat op het punt je plaats in de U23-koersen te verliezen", both: "Je staat op het punt je plaats in de junioren- en U23-koersen te verliezen" },
    intro: `In seizoen 7 heeft een team minstens 6 renners nodig en moet het op ${W.nl.enterRaces} staan om zijn plaats te houden.`,
    deadline: "De deadline is zaterdag 26 december om 17.00 uur Deense tijd. Daarna neemt een ander team de plaats over. Wil je liever alleen trainen, dan hoef je niets te doen.",
    label: { junior: "Junioren:", u23: "U23:" }, ages: { junior: "van 17 jaar of jonger", u23: "van 18 tot en met 21 jaar" },
    one: { junior: `een renner van 17 jaar of jonger in je ${W.nl.junior}`, u23: `een renner van 18 tot en met 21 jaar in je ${W.nl.junior} of ${W.nl.u23}` },
    many: { junior: `renners van 17 jaar of jonger in je ${W.nl.junior}`, u23: `renners van 18 tot en met 21 jaar in je ${W.nl.junior} en ${W.nl.u23}` },
    switchToRaces: (page) => `je team staat op ${W.nl.trainOnly}. Open ${page} en zet ${W.nl.races} op ${W.nl.enterRaces}.`,
    have: (n) => `je hebt straks ${n === 0 ? "geen renners" : n === 1 ? "1 renner" : `${n} renners`}`,
    extendEnough: (have, n, missing, who) => `${have}, omdat ${n === 1 ? `het contract van ${who} afloopt` : `de contracten van ${n} ${who} aflopen`}. Verleng ${n === 1 ? "het" : n === missing ? "ze allemaal" : `er minstens ${missing}`} onder ${W.nl.contracts} bij ${W.nl.myTeam}.`,
    need: (have, missing) => `${have}, dus je komt er ${missing} tekort.`,
    extendSome: (n, who) => `${n === 1 ? `Het contract van ${who} loopt af, en je kunt het verlengen` : `De contracten van ${n} ${who} lopen af, en je kunt ze verlengen`} onder ${W.nl.contracts} bij ${W.nl.myTeam}.`,
    findRiders: (ages, also, page) => `Je kunt ${also ? "ook " : ""}renners ${ages} aantrekken. Loopt hun contract af aan het einde van seizoen 6, verleng het dan ook. Renners van die leeftijd in je seniorenselectie tellen pas mee als je ze met ${W.nl.moveSquad} naar je ${page} verplaatst.`,
    alsoTrainOnly: (page) => `Je team staat ook op ${W.nl.trainOnly}. Open ${page} en zet ${W.nl.races} op ${W.nl.enterRaces}.`,
  },
});

function squadLine(copy: Copy, words: ScreenWords, { squad, riders, expiring, trainOnly }: SquadAtRisk): string {
  const missing = MIN_RACE_ENTRIES - riders;
  if (missing <= 0) return `${copy.label[squad]} ${copy.switchToRaces(words[squad])}`;
  const have = copy.have(riders), who = (expiring === 1 ? copy.one : copy.many)[squad];
  const parts = expiring >= missing
    ? [copy.extendEnough(have, expiring, missing, who)]
    : [copy.need(have, missing), ...(expiring > 0 ? [copy.extendSome(expiring, who)] : []), copy.findRiders(copy.ages[squad], expiring > 0, words[squad])];
  if (trainOnly) parts.push(copy.alsoTrainOnly(words[squad]));
  return `${copy.label[squad]} ${parts.join(" ")}`;
}

/** Én besked pr. hold på spillerens eget sprog, også når begge trupper er ramt. Ukendt sprog får engelsk. */
export function buildYouthSeatNotice(squads: readonly SquadAtRisk[], language: string | null): { title: string; message: string } {
  if (squads.length === 0) throw new Error("Ingen trup at skrive om");
  const key: Language = language !== null && Object.hasOwn(COPY, language) ? language as Language : "en";
  const copy = COPY[key];
  // Indbakken viser ikke linjeskift for denne type, så teksten er skrevet til at blive læst i ét stræk.
  return {
    title: copy.title[squads.length > 1 ? "both" : squads[0].squad],
    message: [copy.intro, ...squads.map((risk) => squadLine(copy, SCREEN_WORDS[key], risk)), copy.deadline].join("\n\n"),
  };
}
