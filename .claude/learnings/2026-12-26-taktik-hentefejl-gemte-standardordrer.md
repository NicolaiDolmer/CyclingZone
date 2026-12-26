# Postmortem · 2026-12-26 · Kunne ordrerne ikke hentes, kunne et gem lægge standardordrer oven i dem

## Hvad skete der?
Fejlede hentningen af holdets ordrer, åbnede Taktik uden fejlbesked og viste rollernes standardordrer.
Ændrede spilleren noget og gemte, kunne det erstatte etapens rigtige ordrer. Fundet i en kontrol af kode, ikke meldt af en spiller.

## Root cause
`RaceTacticsTab.jsx` gjorde enhver hentefejl til `null`, og `null` blev læst som "ingen gemte ordrer".
Et svar uden ordrelisten blev læst på samme måde i `tacticsOrdersAdapter.js`.

## Fix
- Fanen viser sin egen fejlbesked med "Prøv igen", når ordrerne mangler. Så er der intet at gemme.
- Fejler en genindlæsning, røres kladden ikke. Efter en konflikt står de to valg der stadig.

## Forhindret-fremover
`frontend/tests/e2e/9933-tactics-orders-load-error.spec.ts` lader hentningen fejle på tre måder på begge
løbssider. Genindlæsningen efter en konflikt prøves på begge løbssider med én fejltype.
Et løb uden ordrer på siden og en langsom læsning af løbets regler har hver sin prøve.
Ikke prøvet i browser: "for mange kald", planlægningssiden og en konflikt under kopi til flere etaper.

## Læring
"Kunne ikke hentes" og "intet gemt" er to forskellige svar. En side, der kan gemme, skal kende forskel.
