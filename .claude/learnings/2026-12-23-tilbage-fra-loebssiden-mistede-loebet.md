# Postmortem · 2026-12-23 · Tilbage fra løbssiden førte til resultatarkivet

## Hvad skete der?
Åbnede man et løb fra den nye planlægningsside, førte "Tilbage" på løbssiden til resultatarkivet og ikke til planlægningen. Samtidig lå etapens tal oven i etapeknapperne, når panelet var smalt.

## Root cause
Løbssiden vælger sit tilbage-link ud fra `location.state.from`. Den nye side satte det aldrig, og et skift af fane på løbssiden smed det væk, fordi `setSearchParams` ikke tager `state` med. Etapelinjen skiftede form efter vinduets bredde (`sm:`), men panelet deler vinduet med menuen og løbslisten.

## Fix
`frontend/src/lib/planningBackLink.ts` sender sidens adresse med, og `RaceDetailPage.jsx` beholder den ved skift af fane. `RouteProfile.tsx` bruger panelets egen bredde (`@container`).

## Forhindret-fremover
`frontend/tests/e2e/8419-planning-parity.spec.ts` går vejen frem og tilbage med et faneskift imellem og måler, at tallene aldrig ligger oven i en knap ved tre bredder.

## Læring
Når en ny side erstatter en gammel, skal vejene ind og ud af siden også sammenlignes, ikke kun det, siden viser. En flade, der deler vinduet med andre, skal måle sig selv og ikke vinduet.
