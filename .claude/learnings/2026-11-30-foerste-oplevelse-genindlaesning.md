# Postmortem · 2026-11-30 · Første oplevelse: siden hoppede og genindlæste sig selv mens holdet blev oprettet

## Hvad skete der?
Ejeren testede 30/11 med en ny konto. Efter klik på bekræftelseslinket "hoppede siden rundt", var langsom og genindlæste sig selv, mens holdet, rytterne og pengene blev oprettet (#8940). Målt (Supabase + Railway http-log): ca. 21 s fra klik til roligt dashboard, 4 fulde Layout-mounts, og `PUT /api/teams/my` tog 12,1 s server-side.

## Root cause
- Layout auto-oprettede holdet fra signup-metadata (#2068), men monterede `<Outlet/>` (dashboardet) og sine egne hooks PARALLELT med den lange PUT. Dashboardkaldene svarede "intet hold", og kort hoppede ind, efterhånden som data landede.
- #2102 lappede "tomme sider" med en hård `window.location.reload()` efter oprettelsen i stedet for at undgå at montere siderne for tidligt. Reloaden var selv en del af hoppet.
- Backend indsætter holdrækken (med managernavn) FØRST og gør resten (trup, sponsor, akademi, kalender, ungdomsgrupper) bagefter, så enhver mount i de 12 s så et "færdigt" men tomt hold.

## Fix
PR #8941: `TeamReadyGate` står over Layout (App.jsx `ManagerShell`) og monterer først Layout, når holdet findes og vores egen PUT har svaret. Indtil da vises én klar-skærm (`TeamSetupScreen`) med tre ægte hak fra databasen. Reloaden er fjernet. Gaten gælder kun konti bekræftet inden for et døgn uden markør på enheden; alle andre spillere får Layout direkte som før. Hårdt loft 45 s (selvstændig timer, fail-open), og en genindlæsning midt i oprettelsen viser samme skærm.

## Forhindret-fremover
- e2e `first-experience-team-ready.spec.ts`: klar-skærm, hak følger data, ingen dashboard-, Klub-, Scouting- eller indbakke-kald før klar, ingen reload, fast browser-ur.
- Enhedstests for klar-reglerne (`teamSetupProgress.test.ts`), inkl. sponsor-frist mellem sæsoner og ny-konto-vinduet.
- Opfølgning: de 12 s server-side er sit eget spor (#8945).

## Læring
- En gate skal stå OVER den komponent, hvis hooks kræver tilstanden, ikke inde i den. Første version gatede kun `<Outlet/>` inde i Layout, og Layouts egne hooks (Klub/Scouting-nav) hentede stadig uden hold. Det fangede det uafhængige review, ikke testene.
- "Genindlæs siden" som rettelse af en race skjuler roden og bliver selv et symptom. Ret rækkefølgen i stedet.
- En gate foran hele spillet skal afgrænses til de spillere, der kan have brug for den. Ellers ændrer den loading for alle (dashboard-stable-loading #8019/#8022 blev røde).
- Mål "ny konto" fra bekræftelsen, ikke tilmeldingen; ellers mister sene bekræftere den automatiske oprettelse.
