# 2026-12-04: Mit hold og Daglig træning hoppede ved indlæsning (CLS, #9156)

**Symptom:** Ejeren og en spiller (Discord 4/12): trup-tabellen på Mit hold og hele Daglig træning hoppede, mens siden indlæste. Menuen hoppede også.

**Måling:** `PerformanceObserver('layout-shift')` med `sources` mod e2e-mock-data, hvert API-svar forsinket 120-660 ms pr. endpoint (mocks svarer ellers på én gang og skjuler rækkefølgen).

| Side | Før | Efter |
|---|---|---|
| Mit hold, desktop | 0,052 (heraf 0,010 fra siden: faner og tabel 56 px ned) | 0,041 (kun menuen) |
| Mit hold, telefon | 0,020 (faner og tabel 56 px ned) | 0,000 |
| Daglig træning, telefon | 0,065 (faner og tabel 56 px ned) | 0,015 (kun hjælpelinket nederst) |
| Daglig træning, desktop, låst dag | 0,052 (faner 27 px ned) | 0,041 (kun menuen) |

**Rodårsag:** Samme mønster tre steder. Siden blev vist, før alle data der styrer noget OVER fanerne var hentet, og der var ingen reserveret plads:
1. Mit hold: linjen "N af dine ryttere er på auktion" (44 px + margin) blev hentet efter `setLoading(false)` (`loadOwnAuctions` uden `await`).
2. Daglig træning, telefon: guld-knappen i egen række over fanerne afhænger af truppen (ryttere uden dag), men siden vises før truppen (#4160, bevidst for LCP).
3. Daglig træning: Træn nu-tjekket (`useTrainNow`) var ikke med i sidens loading-gate, så noten "dagen er låst" kom efter første tegning.

**Rettelse:** Mit hold venter på de to små opslag (auktioner, transferliste) før visning. Træning reserverer guld-knappens række (`Skeleton h-11`) på telefon, mens truppen hentes, og venter på det første Træn nu-tjek, dog højst 1,5 s (`TRAIN_NOW_FIRST_CHECK_WAIT_MS`).

**Hvorfor slap det igennem:** Ingen test målte layout-skift. Snapshots tages først når siden står stille, og mocks svarer samtidigt, så rækkefølgen af svar aldrig blev prøvet.

**Forebyggelse:** `frontend/tests/e2e/9156-layout-shift-guard.spec.ts` kører i e2e-CI (chromium desktop + telefon; WebKit har ikke API'et). Den forsinker svarene som i målingen og fejler, hvis faner eller tabel flytter sig efter første tegning, eller hvis sidens CLS passerer 0,1. Nyt indhold over en tabel skal enten hentes før visning eller have sin plads reserveret (PAGE_TEMPLATES "Canonical states").

**Åbent:** Menuens egne hop (ca. 0,04 pr. side) er rapporteret til menu-sporet #9153. Dashboardet måler 0,22-0,25 (dagens etaper-skelettet forsvinder på løbsfri dage, #3915/#5389-afvejningen) og kræver et ejer-valg.
