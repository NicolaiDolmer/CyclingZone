# Dashboardets regler — SSOT

> **Læs denne FØR du tilføjer, flytter eller ændrer bredden på noget som helst på `/dashboard`.**
>
> **Ny forside på vej (22/12-2026):** denne fil beskriver dashboardet, som det er i dag, og gælder, til den nye forside er tændt. Alle aftaler om den nye står i [specen for den tilpasselige forside](superpowers/specs/2026-12-22-tilpasselig-forside-design.md) ([#3513](https://github.com/NicolaiDolmer/CyclingZone/issues/3513)). Designet gøres færdigt efter sæsonskiftet 26/12.
>
> Anledningen: 25/8 blev et nyt kort lagt ind i den øvre fuldbredde-stak uden at tjekke, at der allerede fandtes et to-kolonne-grid, og uden at vide at halvdelen af rækkefølgen er afgjort i tidligere issues. Ejer-reaktion: *"Det er da en tudegrim rækkefølge"* og *"lad venligst være med at lave moduler til dashboardet, som kun går fra kant til kant."* Rækkefølgen var ikke dokumenteret noget sted — den lå spredt i kodekommentarer. Denne fil er kilden.

---

## 0. De to regler der oftest brydes

1. **Fuld bredde er undtagelsen, ikke standarden.** Dashboardet har et `grid lg:grid-cols-2 gap-[14px]`. Nye moduler hører som udgangspunkt derned i halv bredde. Fuld bredde kræver en grund, der kan skrives ned — en strip der spænder hele fladen, eller et modul hvis indhold ikke kan læses på halv bredde.
2. **Rækkefølgen i toppen er ejer-besluttet, ikke tilfældig.** Flere placeringer er afgjort i konkrete issues (§2). Flyt dem ikke uden at få et ja — og opdatér kodekommentaren, hvis en beslutning omgøres, så den ikke lyver bagefter.

---

## 1. Hvad tallene siger (Clarity, 19.-25. august 2026)

| Måling | Værdi | Konsekvens |
|---|---|---|
| Gennemsnitlig scroll-dybde | **94,65 %** | Intet gemmer sig nederst. Folk ser næsten hele siden, så rækkefølge handler om *hvor langt de skal scrolle*, ikke om hvad der bliver set |
| Mest klikkede fra dashboardet | Mit Hold 150 · Indbakke 131 · Planlægning 83 · Daglig træning 48 | Dashboardet er en **trampolin**, ikke en destination. De fire mest klikkede ting er links væk fra siden |
| Døde klik på holdnavnet | **470** mod 123 virksomme | Se [#4252](https://github.com/NicolaiDolmer/CyclingZone/issues/4252) |

**Den vigtigste konsekvens af de 94,65 %:** flere fuldbredde-moduler gør ikke noget mere synligt — det gør bare siden længere. Medicinen mod en rodet flade er parring i to kolonner, ikke omrokering.

---

## 2. Placeringer med ejer-historik — flyt aldrig uden nyt ja

| Modul | Regel | Kilde |
|---|---|---|
| Trup-, seniorstart- og kontrakt-advarsler | **Rækker i "Næste træk"**, ingen bokse over kortene. Trup- og seniorstartadvarslen er røde og står øverst; kontraktfristen er en neutral række nederst (fristen ligger længere ude) og tæller alle trupper, for skiftet slipper også U23-ryttere og juniorer fri (ejer 23/12, #9785). På telefon står "Næste træk" over "Seneste resultat" KUN når der er en rød række; ellers som før. Placeringen afgøres, første gang siden vises for holdet, og kortet flytter sig ikke bagefter. En rød advarsel skal altid kunne ses øverst: kommer den efter første visning (truppen hentet efter 1,5 s, eller en gammel cache efter mere end 30 s væk), står den på telefon som den røde boks øverst over kortene, ikke inde i kortet, hvor den kunne ende bag bundmenuen. Det giver et hop, men et mindre end at flytte kortet op (målt 17/12 med eksempeldata, 300 ms svartid, truppen 2,5 s forsinket, telefon 390 px: boks CLS 0,07 til 0,08, kort der flytter op 0,22 til 0,36, main 0,20). Fra lg står den røde række øverst i kortet til højre (y 163 uden etaper, 435 med etaper, af 900). Rækkerne venter ikke på kortets øvrige kald (bestyrelse, indbakke, auktioner): kun de andre rækker har pladsholder, og kortet beholder sin højde. Den ledige plads ligger under rækkerne, så kontraktrækken slutter op om rækken over sig (intet hul) og kan rykke op, når pladsholderen forsvinder. Fra lg står kortet til højre, også i DOM-rækkefølgen (tastatur og skærmlæser). Skjuler manageren "Næste træk" i Tilpas, forbliver kortet skjult, og advarslerne står i stedet som bokse øverst (ejer 17/12, 1A); kontraktfristen som boksen fra main med mains tekst, link til kontrakterne og "Forstået, lad dem udløbe" (kontrol af b976a32a). Knappen lukker kontraktfristen for sæsonen, til en ny rytter kommer ind i vinduet (#4387). Tælleren i kortets hjørne er det neutrale, kantede `Badge`, ikke guld (ejer 17/12, 2A). | Ejer 17/12 ([#9447](https://github.com/NicolaiDolmer/CyclingZone/issues/9447)); afløser "allerøverst" (ejer 25/8) |
| Seniortrup under startgulvet | Rød række i "Næste træk" (se ovenfor); kun aktive managerhold med færre end `MIN_RACE_ENTRIES` reelle seniorryttere. Link til markedet, ingen dismiss. Forsvinder når den indlæste trup når gulvet. | [#5867](https://github.com/NicolaiDolmer/CyclingZone/issues/5867) (strip-designet afløst af [#9447](https://github.com/NicolaiDolmer/CyclingZone/issues/9447), ejer 17/12) |
| `SeasonSignupCard` (Tilmeld næste sæson) | Lige under trup-/kontrakt-advarslerne, over dagens etaper — samme konto-risiko-klasse | [#452](https://github.com/NicolaiDolmer/CyclingZone/issues/452), ejer-go 23/9 |
| Comeback (#8970) | Samme plads som sæsontilmeldingen. Tre serverstyrede trin for division, trup og første løb, indtil holdet har kørt det første løb efter tilbagevenden. Velkomstkortet har pladsen i guldprioriteten, når det har et udtagelseslink. Mens velkomstkortet er synligt, skjules det almindelige holdudtagelseskort. Næste træk vises efter sin egen synlighedsregel. | [#8970](https://github.com/NicolaiDolmer/CyclingZone/issues/8970), ejer-go 1/12 |
| `RacePausedBanner` | Kun mens løbene er pauset: lige over `TodayStagesStrip`, under advarslerne og `SeasonSignupCard`. Under en pause viser dashboardet ingen gamle starttider (dagens etaper og "næste etape" skjules, til ny start er kendt). Ikke en nudge-banner (tæller ikke med i "maks én nudge") og kan ikke slås fra, fordi den retter forkert information | [#6970](https://github.com/NicolaiDolmer/CyclingZone/issues/6970), ejer-default 22/10 |
| `TodayStagesStrip` | Øverst i indholdsflowet, kun advarsler (og pause-banneret) må stå over | [#3915](https://github.com/NicolaiDolmer/CyclingZone/issues/3915), justeret af ejer 25/8 |
| `MyLatestResultCard` | Første-løbs-øjeblikket ejer toppen indtil resultatet er set | [#3310](https://github.com/NicolaiDolmer/CyclingZone/issues/3310) |
| `OnboardingProgressCard` | Over "Næste træk" | [#2288 B](https://github.com/NicolaiDolmer/CyclingZone/issues/2288) |
| `SeasonWrapNudgeCard` | Før "Næste træk" ved sæson-lukning | [#2752](https://github.com/NicolaiDolmer/CyclingZone/issues/2752) / [#2361](https://github.com/NicolaiDolmer/CyclingZone/issues/2361) |
| `SeasonStartGuideCard` | Over "Næste træk" ved sæsonstart | [#2925](https://github.com/NicolaiDolmer/CyclingZone/issues/2925) |
| Linjen til "Sæsonskiftet" (`SeasonChangeLine`) | Én linje tekst med link lige under sidehovedet (på telefon under saldolinjen), over spørgeskemaet. Vises fra seks dage før skiftet, til det er færdigt, og ellers ikke. Den er en frist ved sidehovedet, ikke et modul: ingen boks, ingen guld-knap, ikke en nudge og ikke i Tilpas. Første visning venter på svaret inden for det samme 1500 ms-budget; fejler opslaget, er linjen der ikke. Kontakt: `season_change_page_9785` | [#9785](https://github.com/NicolaiDolmer/CyclingZone/issues/9785), ejer-go 23/12 |

---

## 3. Layout-kontrakten

- **Én gold primary-knap pr. view**, styret af `computeDashboardGoldCta`. Et nyt modul må ikke tage den.
- **Maks én nudge-banner ad gangen.** Discord-nudgen er den ene i dag. Nye moduler bygges som `Card`, ikke som banner, så de ikke tælles med i den regel.
- **Betingede moduler må ikke efterlade tomme grid-celler.** Er et par sat op, og det ene modul er skjult, skal cellen kollapse.
- **Alt kan slås fra.** Nye moduler registreres i `DashboardCustomizeMenu` ([#1005](https://github.com/NicolaiDolmer/CyclingZone/issues/1005)) efter det eksisterende mønster.
- **Et modul må aldrig kunne vælte dashboardet.** Fejler dets datakald, forsvinder modulet stille — dashboardet viser ikke en fejltilstand på grund af et sekundært kort.
- Design i øvrigt: `docs/design/PAGE_TEMPLATES.md`. Hairline-borders, 5px radius, tabular figures, stroke-ikoner, ingen emoji, farver kun via cz-tokens.
- **Indlæsning (ejer 11/11, #2230, valg A):** hvert fast kort viser indhold, når det er klart; resten beholder stille grå pladsholdere. Den fælles `ReservedBody` reserverer kortets listekapacitet gennem loading/content/empty. Ramme og overskrift bliver stående. Refresh beholder de kendte data. Betingede kort skal stadig følge synlighedsreglerne ovenfor; en midlertidig stribe må ikke skubbe resten af siden, når den viser sig at være tom.

**#8019 / #8022 initial layout:** resolve conditional presence before the first content layout only within a single 1500 ms budget starting at component mount (including core/team requests). After that budget, reveal the page frame and every ready fixed card; unresolved roster, balance and standings keep honest skeletons rather than numeric or empty defaults. The stage strip reserves its existing card footprint while its presence or initial team/season identity is unknown, unless the device remembers the answer (#9181, below). Failed dependent-entry responses retain known registrations. A confirmed empty strip still disappears; a valid late conditional module still appears. This can cause a late presence shift and must be reported alongside CLS and time to actual useful content, never hidden by extending the full-page loader. Optional modules and dependent entry rows do not extend the global wait. Dependent entry rows and the whole selection candidate loop each have an 8 s background request budget. Stage profiles, winners and standings enrich real fixed-height cards independently; enrichment failure keeps the base card and hides the secondary standing line and winner line (#8097: unavailable data is never presented as a pending standing); the pending-standing text shows only when standings were fetched and genuinely are not settled yet. Derive the result badge from server state on its first render; retain known lists and action links during refresh.

**#9181 remembered answers (CLS):** the device remembers, per team, the last answer to two conditional questions in `localStorage` key `cz_dashboard_reserve_9181` (`frontend/src/lib/dashboardReserveHints.ts`) and uses it until the fresh answer arrives:
- *Today's stages* (per team and Copenhagen day): remembered "no stages today" means the strip reserves nothing while it loads. Remembered "stages" or an unknown answer (new device, new day, other team) keeps the reserved footprint above.
- *Missing squad selection* (per team): remembered "missing" means `TeamSelectionCtaSkeleton` holds the card's place while the selection check is pending. When the real card replaces it, it keeps the placeholder's text-column height (`TeamSelectionCtaSlot`, same rule as `ReservedBody`). The hint also remembers whether the card had a countdown (`squadCountdown`): the skeleton shows the countdown line only then, and the held height is 71 px with a countdown and 54 px without, so the settled card matches the card a fresh load would draw. Remembered "not missing" or unknown reserves nothing; a late card may then still appear.
- Invalidation: every fresh answer overwrites the hint; saving a squad selection (`RaceSelectionPanel`) forgets the squad hint; sign-out clears the key; a hint for another team is ignored.
- Hints only decide whether space is reserved. They never decide what content is shown.

---

## 4. Modulrækkefølgen (efter omlægningen 25/8, PR [#4249](https://github.com/NicolaiDolmer/CyclingZone/pull/4249))

**Øvre del.** **Tilmeld næste sæson** (#4592/#452 — flyttet op fra engangskortene efter ejer-go 23/9; flag-gated, kun for parkerede/sovende hold, ingen dismiss med vilje) · **Pause-banner** (`RacePausedBanner`, #6970, kun mens løbene er pauset) · Dagens etaper (fuld) · [Seneste resultat | Næste træk med advarslerne som rækker; på telefon Næste træk først ved en rød række] · [Holdudtagelse | Sæsonstatus] · betingede engangskort (Udviklings-overgang, Onboarding-progress, Onboarding fuldført, Sæson slut, Sæsonstart-guide, Første sejr, **Årsmøde-genvej** (`AnnualMeetingNudgeCard`, #4557 S-M2d — flag-gated på GET /board/meeting `available:true`, lige før to-kolonne-gridet, ingen dismiss), Discord-nudge).

**To-kolonne-gridet.** [Auktioner | Transfers] · [Løb | From the forum] · [Stilling/pulje | Økonomi-prognose] · [Seneste resultater | Rytter-rangliste] · [Bestyrelse | …].

Bestyrelsen mistede sin `lg:col-span-2` i omlægningen: /board har 959 sessions mod Mit Holds 5.955, så den fyldte mest og blev brugt mindst.

**23 moduler i alt ved omlægningen 25/8 (siden kommet til: pause-banneret, #6970). Ingen blev fjernet i omlægningen** — 9 flyttede plads, 6 gik fra fuld til halv bredde, og ét (forum-kortet) var nyt.

---

## 5. Tjekliste før du tilføjer et modul

Kalenderhandlingerne på dashboardet åbner `/planning?tab=calendar`. Det gælder sæsonstatus, kortet Kommende løb og kalenderlinks i tomtilstandene for Seneste resultater og Rytterrangliste. Refs #8447.

Begynderforløbets tjekliste og afslutningskort følger begge serverens `dismissed`- og `established`-status. Tjeklistens rundvisning er en sekundær handling. Status for udført træning vises ved træningstrinnet eller som feedback på en handling i tjeklisten.

1. Kan det være i halv bredde? Hvis ja, hører det i gridet. Hvis nej, skriv hvorfor i kodekommentaren.
2. Rører placeringen en af rækkerne i §2? Så skal ejeren spørges først.
3. Er det registreret i `DashboardCustomizeMenu`?
4. Forsvinder det stille, hvis dets datakald fejler?
5. Tager det viewets guld-knap eller nudge-slot? Det må det ikke.
6. Er dashboard-snapshottet opdateret i alle tre Playwright-projekter?

### #8022 review geometry follow-up

The unknown header identity uses compact, capped skeleton widths so it does not force the action cluster onto an extra mobile row. While balance is pending, its existing optional locked-balance line holds a local skeleton; confirmed zero still removes that line. Undefined latest-result data renders the existing Card/header and quiet pending body matching the measured synthetic fixture anatomy (355px desktop / 394px mobile; other histories and first-race variants can differ): five 58px rows, plus two mobile wrapping lines. Null/error and confirmed-empty behavior remain unchanged. This reserves genuine pending data only; late conditional content and a confirmed-empty stage strip still follow their established visibility rules, and their remaining CLS must be reported separately.

### #8019 bestyrelsen for sig selv (ejer 20/11: hurtigt, men uden blink)

Bestyrelsesstatus hentes parallelt med kernedata og holder ikke siden tilbage. Den er et modul som alle andre: fejler kaldet (netværk eller HTTP), skjules kun bestyrelseskortet, og dashboardet går aldrig i offline-tilstand på grund af det. Kernen siger selv til, når spillets server ikke kan nås: fejler både holdlisten og rytterlisten, er kernen utilgængelig og viser sin fejltilstand med Prøv igen (#5312).

- **Ingen pladsholder for bestyrelseskortet.** Det vises først, når en etableret plan findes. En grå kasse, der forsvinder igen for spillere uden plan, er et blink.
- **Global Rank holdes skjult, til bestyrelsen er afklaret.** Den står efter bestyrelseskortet, så et sent kort ellers ville flytte den. Widget'en monteres med det samme, så dens egen læsning ikke venter.
- **Næste træk bliver i sin reserverede ventetilstand, til bestyrelsen er afklaret.** Listen kan få et bestyrelsespunkt og skifter derfor aldrig indhold efter første visning.
- **Trup-punktet (#8982, ejer 3/12):** Sæsontjeklisten viser intet tal. Teksten forklarer grunden (to løb samme dag, én rytter kører ét). Fluebenet bruger fortsat den interne vejledningstærskel `SEASON_START_SQUAD_TARGET`, som ikke er en spilregel. Afslutningskortet har en særskilt overskrift om de fire introduktionstrin.
- **Sæsonstart-guiden:** i sæsonstart-vinduet venter siden på bestyrelsen inden for det samme budget som de øvrige betingede kort, så guidens bestyrelsespunkt er afgjort ved første visning.
- Spørgeskemakortets tilstedeværelse afklares med den øvrige øvre del inden sidens eksisterende ventefrist.
