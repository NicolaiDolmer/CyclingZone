# Træning og udvikling: kvalitetsgennemgang, fase 1 (5/12)

Spor 9 for dirigenten. Ejerens ordre 5/12: alt nyt trænings-UI skal være tændt, færdigbygget, som wireframet eller bedre, leve op til TASTE og designsystemet, og alle indsendte fejl skal være fulgt til dørs.

**Metode og grænser (læs først)**
- Skærmbilleder og DevTools er taget i **preview-mocken** (localhost, ingen login, intet password), computer 1440 og telefon 390, med alle prod-kontakter sat manuelt. Jeg har **ikke** set prod med rigtige data: der findes ingen testkonto til prod, og ejerens konto bruges ikke. Prod-tilstand er derfor kun målt i databasen (kontakter, kendte fejl, #9198).
- Performance-tal er fra et produktionsbuild af mocken uden netværk. De viser rendering, ikke API-tid.
- Discord-forum (#bugs, #feedback) kunne ikke listes via MCP (kræver thread-id). Q&A, general og ejerens kanal er læst.
- Billeder: `billeder/` (14 skærme + 2 annoterede). Rå Lighthouse-rapporter er ikke committet.

## Prioriteret liste til dirigenten

| # | Fund | Type | Forslag |
|---|---|---|---|
| 1 | **Preview viser ikke prod-træningssiden.** Mocken har R5, W1, XP, katalog v3 og bonus slukket som standard (kommentarer siger "off", prod er on siden 21/11-3/12). Ugeblokke kan slet ikke vises (mocken sender ikke `weekPriorityEnabled`). Ejeren kan altså ikke teste træning på preview før live. | Teknisk | Fase 2-PR: mockens standard = prod-kontakterne, plus ugeblok-data. Ingen spillertekst. |
| 2 | **#9198 holder ikke i prod.** Spillerens melding gælder aftenen 26/11. Den dato har 0 rækker med `source_slot` for alle 3 hold med ugeplaner, så reglen var ikke aktiv endnu (stempler fra 27/11). Fra 27/11 til 4/12 kørte det låste pas i 89 af 94 rytter-datoer. De 5 andre fik planen rettet bagefter, så de beviser intet. | Afklaring | Ikke på kendte fejl. Luk #9198 som "ikke reproduceret" efter dirigentens ja. |
| 3 | **Kontrast på formpladerne** (grøn plade, 12 px tekst): 4,26 og 4,46 mod kravet 4,5 (Lighthouse, I dag på telefon). | Teknisk (a11y) | Fase 2: justér pladefarverne. Billede til ejeren, da farven er synlig. |
| 4 | **Trøje- og talentikoner er 20 px trykflade** uden luft omkring (telefon). MOBILE_TASTE kræver mindst 24 px. | Teknisk | Fase 2: større trykflade, samme ikon. |
| 5 | **Skjulte navne passer ikke med teksten.** "Brug" på dagens beslutning, evne-knapperne og forkortede rytternavne på Udvikling har `aria-label` uden den synlige tekst (WCAG 2.5.3). | Teknisk | Fase 2: synlig tekst først i navnet. |
| 6 | **Manglende tilstande:** Udvikling (XP), TeamDevelopmentTab og RiderDevelopmentTab mangler fejl- og tom-tilstand. GroupsTabV2 og TalentTable mangler loading. TrainingPage har ingen fejlvisning, hvis hele indlæsningen fejler. | Teknisk (TASTE) | Fase 2: brug fælles `ErrorState`/`EmptyState`/`SkeletonLines`. |
| 7 | **Gammel tekst i Rapport:** "No training runs yet. Once daily training is live…" (daglig træning har været live siden juni). Vises kun på den gamle rapport-sti. | Tekst | Fase 2 sammen med #8: fjern eller ret. |
| 8 | **Død kode bag tændte kontakter:** den gamle TrainingPage-gren (`training_page_r5` off), `ProgramR5.tsx` (erstattet af ProgramWeekV2) og den gamle AcademyPage-visning. Registrets `decide_by` for R5 (4/12) og akademi v2 (30/11) er overskredet. | Teknisk | Fase 2: oprydnings-PR efter ejerens ja til at gøre kontakterne permanente. |
| 9 | **Fanerækken hopper ca. 25 px** mellem Program og de andre faner, fordi Train now og låseteksten skjules på Program (bevidst: én guld-knap). Se `billeder/A2-sidehoved-program-vs-grupper.png`. | Design | **Ejer-spørgsmål:** reservér højden, eller lad den hoppe? |
| 10 | **Wireframe 17/11 mod bygget:** skitsen har en Rotation/Week blocks-vælger øverst og en uge-oversigt med låse og "taget af løb". Preview viser kun "Own week" (se `billeder/A1-program-vs-wireframe.png`). Koden har editoren (`WeekBlockEditor`, opt-in pr. plan, #8776), men jeg kan ikke vise den, før fund 1 er rettet. | Design | Billede med ugeblokke efter fund 1, derefter ejerens dom. |
| 11 | **Modal er ikke native `<dialog>`.** Den bygger på en portal-div med `role="dialog"`. Modern web guidance (`dialog`) anbefaler `showModal()`, så Esc, fokus og den inaktive baggrund følger med. Gælder 5 dialoger i træning. | Teknisk | Er allerede komponent 8 i designsystem-sporet. Ingen ny PR her. |
| 12 | **Både EN- og DA-sprogfiler hentes** for training, trainingR5 og trainingXp på hver visning (6 filer i stedet for 3). | Teknisk (lille) | Undersøg i fase 2, om fallback-sproget kan hentes dovent. |

**Målinger (mock-build, ingen throttling):** I dag LCP 636 ms, CLS 0,04 (sidemenuen, ikke træning), INP 62 ms ved klik på indsats og fane. Program LCP 379 ms, CLS 0. Lighthouse-tilgængelighed (telefon): I dag 94, Program 100, Udvikling 100. Ingen konsolfejl (eneste 404 er Vercel-scriptet, som ikke findes lokalt). Intet sidelæns overløb på 390 px på nogen af de 7 skærme.

## Kontakter (prod `app_config`, 5/12)

Alle trænings- og udviklingskontakter er **on**, undtagen 4, der bevidst er slukket uden UI: `development_score_v2` (parkeret), `academy_drift_enabled` (slukket i S5, rest i `FinanceForecastCard.jsx`), `season_academy_intake_enabled` (sikkerhedsventil) og `academy_ai_weekly_pull_enabled`. Ingen halvbyggede skærme bag slukkede kontakter. Registret mangler `training_effort_levels` (on i prod siden 21/11). Det rettes i fase 2.

## Fejl og mangler siden oktober

Kilder: ca. 175 GitHub-issues, 41 kendte fejl med område træning, Discord (Q&A, general, ejerens kanal).

**Kendte fejl, der stadig er åbne og vises for spillerne:** #9044, #9045, #9195, #8607, #8688, #8689, #8026 (bekræftet), #8604 (rettes), #5911 (rettes), #8924, #5683, #8855, #7298, #7370 (undersøges). Alle har et issue.

**Åbne fejl uden synlig rettelse:** #9195, #9198 (se fund 2), #9045, #9044, #9133, #8607, #8688, #8684, #8421, #8088, #8026, #7370, #7091.

**Åbne issues, der ser løste ud** (PR merget, label done, men issuet er åbent). Tjekkes og lukkes med prod-bevis i fase 2: #8190, #8606, #8933, #9156, #9118, #7233, #7928, #8709, #8959, #8646. Bag slukket eller ikke-tændt kontakt: #8180, #8592, #8776, #8614, #7584.

**Lukket uden tydeligt fix.** Skal genses: #7757 (lukket på en docs-PR, genåbnet 26/11), #7737, #7739 og #7741 (lukket ved oprydning 30/11, #7739 bygger på en PR bag slukket kontakt).

**Spillerfund på Discord uden issue** (anonymiseret):
1. Train now-knappen dukkede op omkring kl. 20, men gjorde ingenting (7/10). Sandsynligvis overhalet af #6461/#8031. Mangler bekræftelse.
2. Det er uklart, at Train now låser dagens løbsudtagelse (9/10). Teksten står nu under knappen (#9002). Dækket.
3. Hjælpetekst: hvad betyder over 100 %, og hvorfor højst 1 point pr. dag (1/11)? Delvist forældet efter XP-modellen. **Mangler issue.**
4. Potentiale (trup) og Prognose (Udvikling) sorterer forskelligt, og en spiller foreslår at slå fanerne sammen (10/11). **Mangler issue.**
5. Træning udeblev efter sæsonskiftet, "ferie fra træning" (26/10). Kan være #7298 eller #8606. Mangler afklaring.

Jeg opretter issues for 3 og 4 i fase 2, hvis dirigenten siger ja.

## Ejer-spørgsmål (ét ad gangen, via dirigenten)
1. Fund 9: Skal fanerækken stå fast (reservér plads til Train now-rækken på Program), eller er hoppet i orden?
2. Fund 10: kommer efter fund 1, med billede af ugeblokkene side om side med wireframet.
3. Fund 3: ny grøn tone på formpladerne (billede før/efter).
