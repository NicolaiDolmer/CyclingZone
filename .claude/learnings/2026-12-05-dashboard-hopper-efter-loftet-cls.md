# 2026-12-05: Dashboardet hoppede, når moduler svarede efter 1,5 s-loftet (CLS, #9181)

**Symptom:** Clarity p75 (27/11-4/12): dashboard CLS 0,14 telefon / 0,38 computer. Mål: ≤ 0,1.

**Måling:** preview-build + e2e-mocks med forskudte svar (som #9156-vagten), live flag, og etape-planen og udtagelses-kontrollen forsinket 1,5 s ekstra (en langsom forbindelse, hvor de lander efter sidens loft).

| | Før | Efter |
|---|---|---|
| Telefon 390 px, sidens indhold | 0,219 | 0,0002 |
| Computer 1440 px, sidens indhold | 0,229 | 0,014 |

(Menuens egne hop, ca. 0,03 pr. computerside, er ikke talt med; de hører til #9153.)

**Rodårsag:** Dashboardet vises efter højst 1,5 s (#2444/#8022), også når to moduler ikke har svaret:
1. "Dagens etaper" reserverede et kort (~265 px med header) mens den hentede (#5389) og kollapsede til intet på dage uden etaper (#3915). Kommentaren kaldte kollapset "lille"; målt flyttede det hele siden ~270 px op.
2. "Udtag dit løbshold" afhænger af kæden core → race_entries → /api/races/:id/selection og kom efter loftet; rækken voksede 50 → 113 px, og alt under rykkede 65 px (kun computer, hvor rækken er synlig).

**Rettelse (spor C, dirigent 5/12):** loftet og #3915 står uændret. Enheden husker det seneste svar pr. hold (`lib/dashboardReserveHints.ts`, nøgle `cz_dashboard_reserve_9181`; etaper pr. København-dag). Er svaret "ingen etaper i dag", reserverer striben ikke. Manglede holdet en udtagelse sidst, holder `TeamSelectionCtaSkeleton` kortets plads med samme linjehøjder. Ukendt svar (første besøg i dag, nyt hold, blokeret lager) = samme opførsel som før. Et gemt hold glemmer "mangler" (`RaceSelectionPanel`).

**Hvorfor slap det igennem:** #9156-vagten forsinker svar 120-660 ms, så alt lander før loftet. Ingen test lod et modul svare efter loftet.

**Forebyggelse:** `frontend/tests/e2e/9181-dashboard-layout-shift.spec.ts` lader begge moduler svare 1,5 s efter de andre og fejler, hvis sidens indhold flytter sig mere end 0,02. Lærdom: et loft på visningen betyder, at alt der kan svare efter loftet, skal have kendt plads, ellers flytter det siden.

**Åbent:** første besøg på en dag uden etaper reserverer stadig (ingen viden endnu). "Aktive auktioner"-rækken nederst giver 0,014 på computer.
