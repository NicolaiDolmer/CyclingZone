# 2026-12-04: Mit hold og Daglig træning hoppede ved indlæsning (CLS, #9156)

**Symptom:** Ejeren og en spiller (Discord 4/12): trup-tabellen på Mit hold og hele Daglig træning hoppede, mens siden indlæste. Menuen hoppede også.

**Måling:** `PerformanceObserver('layout-shift')` med `sources` mod e2e-mock-data, hvert API-svar forsinket 120-660 ms pr. endpoint (mocks svarer ellers på én gang og skjuler rækkefølgen).

| Side | Før | Efter |
|---|---|---|
| Mit hold, desktop | 0,052 (heraf 0,010 fra siden: faner og tabel 56 px ned) | 0,041 (kun menuen) |
| Mit hold, telefon | 0,020 (faner og tabel 56 px ned) | 0,000 |
| Daglig træning, telefon | 0,065 (faner og tabel 56 px ned) | 0,015 (kun hjælpelinket nederst) |
| Daglig træning, desktop, låst dag | 0,052 (faner 27 px ned) | 0,041 (kun menuen) |

Tallene er målt med mock-flagene (uden `training_page_r5`). Med alle live flag (prod-layoutet, R5) på den nye kode: træning telefon 0,0004, træning desktop ca. 0,04-0,05 (menuen plus små rækkeskift inde i tabellen, når skelettet bliver til rækker; fanerne står stille), Mit hold telefon 0,0001.

**Rodårsag:** Samme mønster tre steder. Siden blev vist, før alle data der styrer noget OVER fanerne var hentet, og der var ingen reserveret plads:
1. Mit hold: linjen "N af dine ryttere er på auktion" (44 px + margin) blev hentet efter `setLoading(false)` (`loadOwnAuctions` uden `await`).
2. Daglig træning, telefon uden R5: guld-knappen i egen række over fanerne afhænger af truppen (ryttere uden dag), men siden vises før truppen (#4160, bevidst for LCP). I R5 (prod) afgør truppen ikke knappen, så pladsen reserveres kun, når truppen stadig kan bringe den.
3. Daglig træning: Træn nu-tjekket (`useTrainNow`) var ikke med i sidens loading-gate, så noten "dagen er låst" kom efter første tegning.

**Rettelse:** Mit hold venter på de to små opslag (auktioner, transferliste) før visning. Træning reserverer guld-knappens række (`Skeleton h-11`) på telefon, mens truppen hentes og kun når truppen kan bringe knappen, og venter på det første Træn nu-tjek, dog højst 1,5 s (`TRAIN_NOW_FIRST_CHECK_WAIT_MS`; antagelse, ingen prod-latensmåling).

**Hvorfor slap det igennem:** Ingen test målte layout-skift. Snapshots tages først når siden står stille, og mocks svarer samtidigt, så rækkefølgen af svar aldrig blev prøvet. Og e2e-mocks kører med flag, der ikke er prods: vagtens første udgave målte træningssiden uden R5, som spillerne har haft siden 21/11 (fanget af det uafhængige review).

**Forebyggelse:** `frontend/tests/e2e/9156-layout-shift-guard.spec.ts` kører i e2e-CI (chromium desktop + telefon; WebKit har ikke API'et). Den forsinker svarene som i målingen, kører hver side både med mock-flagene og med alle flag, `docs/FEATURE_REGISTRY.yml` markerer `live`, lægger en af holdets egne ryttere på auktion, og fejler, hvis faneliste eller tabel (eller en boks, der indeholder dem) flytter sig efter første tegning, eller hvis sidens CLS passerer 0,1. Lærdom: e2e-vagter for layout skal køre med prods flag, ikke kun mock-standarden. Nyt indhold over en tabel skal enten hentes før visning eller have sin plads reserveret (PAGE_TEMPLATES "Canonical states").

**Åbent:** Menuens egne hop (ca. 0,04 pr. side) er rapporteret til menu-sporet #9153. Dashboardet måler 0,22-0,25 (dagens etaper-skelettet forsvinder på løbsfri dage, #3915/#5389-afvejningen) og kræver et ejer-valg.
