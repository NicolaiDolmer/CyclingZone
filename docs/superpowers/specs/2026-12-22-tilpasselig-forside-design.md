# Den tilpasselige forside (`/dashboard`): alle aftaler samlet

> **Status 22/12-2026:** retningen er valgt af ejeren, og designet er **ikke færdigt**. Ejeren 22/12, ordret: "Lad os designe forsiden færdigt efter sæsonskiftet." Der er ikke givet byggestart.
> **Epic:** [#3513](https://github.com/NicolaiDolmer/CyclingZone/issues/3513). Research og skitser: [#8300](https://github.com/NicolaiDolmer/CyclingZone/issues/8300).
> **Erstatter** den faste rygrad i [specen fra 7/8](2026-08-07-dashboard-hybrid-rework-design.md). Resten af den spec gælder, hvor den ikke strider mod denne.
> **Sådan læses filen:** afsnit 1 er besluttet og spørges der ikke om igen. Afsnit 4 er forslag, som ejeren ikke har sagt ja til.

## 1. Ejerens beslutninger

Alle er fra 22/12-2026, når andet ikke står.

| # | Beslutning | Ejerens ord |
|---|---|---|
| 1 | Spilleren bygger selv sin forside af felter, og den former sig efter skærmen | "Kan vi bygge og designe et fuldt ud tilpasseligt dashbboard til den enkelte spiller, som de helt selv kan skræddersy og vælge deres elementer de ønsker? Kan vi designe et dashboard som tilpasser den bruger og skærm de bliver vist på?" |
| 2 | **Alt er frit.** Alle felter kan flyttes og fjernes, også Næste træk og Siden sidst. Kun røde advarsler lægger sig altid øverst | "Alt er frit" |
| 3 | Standarden er det, spillerne bruger mest: visninger og tryk talt lige meget | "Tænker standard skal være det spillerne bruger mest. Altså en kombination af det med flest visninger og flest klik" |
| 4 | Forum, seneste resultater, økonomi, bestyrelsen og verdensranglisten er ikke i standarden, men kan tilføjes | "A - Ja. Alle rangliste widgets, kan evt samles i en og gøres ensartet? [...] global rank, kan findes under "verden" ved rangliste widget etc?" |
| 5 | Ét ranglistefelt med fanerne Division, Ryttere og Verden. Standard viser toppen og dem omkring dig. Fanen "Global Rank" på siden Ranglister hedder fremover "Verden" | "a - Lav også gerne global rank til ryttere i planerne" (rytternes verdensrangliste: [#9748](https://github.com/NicolaiDolmer/CyclingZone/issues/9748)) |
| 6 | Ét felt med dit løb: seneste resultat, næste løb og om holdet er udtaget | "Ja, ét felt med dit løb (Anbefalet)". Bekræfter valg 16 D fra 17/12 ([#9447](https://github.com/NicolaiDolmer/CyclingZone/issues/9447)) |
| 7 | Siden sidst: højst tre nyheder, kan trykkes på, vises ikke når intet er nyt | "Ja, tre nyheder på forsiden (Anbefalet)" |
| 8 | Populære ryttere: ét felt med fanerne Visninger (dag, uge, måned) og Nye følgere (uge, måned), med pile for ændring. Kun antal, aldrig hvem | "A: Ét felt med faner (Anbefalet)" ([#957](https://github.com/NicolaiDolmer/CyclingZone/issues/957)) |
| 9 | Kun relevant og brugbart indhold på forsiden | "Kun relevante og brugbare informationer på forsiden tænker jeg. Hvis vi kan se at spillerne slet ikke vil bruge det, så burde det måske slet ikke være på forsiden?" |
| 10 | **Aldrig dårligere end i dag på et eneste område** | "Dashboardet må ikke blive dårligere end det nuværende dashboard på et eneste område. Kun det samme eller bedre. Skal følge taste, visuelle guidelines, design system mv. [...] Skal følge best practice webdesign. Skal følge alle vores nyeste teknologier på fantastiske måder. Skal overgå spillernes forventninger." |
| 11 | Ændringerne tages én ad gangen, i trykbare wireframes med muligheder og ægte data | "lad os tale ændringerne igennem en af gangen. Kom gerne med forslag til nye elementer og ændringer udfra hvordan spillerne faktisk bruger det idag" og "Kan vi arbejde på disse ting i visuelle wireframe med muligheder?" |
| 12 | Holdenes logo, trøje og land skal være færdige, før forsiden gøres færdig | "Jeg vil gerne have lavet logo til holdene og trøjer til holdene og nationer til holdene lavet færdige før den store ændring til dashboardene laves færdige tænker jeg?" ([#5115](https://github.com/NicolaiDolmer/CyclingZone/issues/5115), [#3984](https://github.com/NicolaiDolmer/CyclingZone/issues/3984)) |
| 13 | Resten af designet laves efter sæsonskiftet 26/12-2026 | "Lad os designe forsiden færdigt efter sæsonskiftet." |

Tidligere samme dag bekræftede ejeren, at den nye forside skal ud **før** spillets udgivelse ("Ja lad os endelig opdatere dashboardet snarligt").

**Ikke godkendt, selv om det er blevet spurgt:** at fjerne syv af dagens kort. Intet kort forsvinder fra spillet. Et felt, der ikke er i standarden, skal kunne vælges til.

## 2. Felterne

20 felter i den trykbare prøve. "Standard" følger rækkefølgen i beslutning 3, målt over 28 dage til 22/12. Tallene bag er private.

| Felt | Gruppe | I dag | Standard | Hvad det viser | Designet |
|---|---|---|---|---|---|
| Dagens løb | Løb | ja, som to kort | 1 | Din bedste rytter, etapens profil, resultat, næste etape | Forslag klar, se afsnit 4 |
| Næste træk | Overblik | ja | 2 | Det, der kræver noget af dig, med frister | Mangler gennemgang |
| Sæsonens gang | Løb | ja | 3 | Hvor langt sæsonen er | Mangler gennemgang |
| Ranglister | Stilling | ja, tre kort | 4 | Division, Ryttere, Verden | **Valgt** (beslutning 5) |
| Siden sidst | Overblik | nej | 5 | De tre vigtigste nyheder, også store øjeblikke | Princip valgt (beslutning 7) |
| Auktioner og tilbud | Marked | ja, to kort | 6 | Dine bud, om du er overbudt, tilbud | Mangler gennemgang |
| Kommende løb | Løb | ja | 7 | Dine næste løb, og om holdet er udtaget | Mangler gennemgang |
| Populære ryttere | Stilling | nej | nej | Mest sete og nye følgere, med pile | **Valgt** (beslutning 8) |
| Store øjeblikke | Hold | ja | i Siden sidst | Første podie, første sejr, trøjer | Mangler gennemgang |
| Din dag | Løb | nej | nej | Tidslinje: sket, nu, bagefter | Mangler gennemgang |
| Dine seneste løb | Løb | ja, i resultatkortet | nej | Resultat, point og præmie løb for løb | Mangler gennemgang |
| Vindere i divisionen | Løb | ja | nej | Hvem vandt de seneste løb | Mangler gennemgang |
| Form og træthed | Hold | nej | nej | Hvem er klar, hvem skal hvile, hvem er skadet | Mangler gennemgang |
| Dagens træning | Hold | nej | nej | Hvem blev bedre i dag | Mangler gennemgang |
| Kontrakter | Hold | kun som advarsel | nej | Hvem udløber snart | Mangler gennemgang |
| Ønskeliste | Marked | nej | nej | Ryttere, du følger | Mangler gennemgang |
| Økonomi | Klub | ja | nej | Forventet resultat i næste sæson | Mangler gennemgang |
| Bestyrelsen | Klub | ja | nej | Hvor tilfredse de er | Mangler gennemgang |
| Genveje | Klub | nej | nej | Knapper til de sider, du selv bruger mest | Mangler gennemgang |
| Fra forummet | Klub | ja | nej | De nyeste tråde | Mangler gennemgang |

Hvert felt findes i en eller flere af størrelserne lille, bred og stor. Størrelsen bestemmer, hvor meget der står i feltet.

Engangs- og forløbskort (første dag, første løb, tilbage efter pause, tilmelding, sæsonstart, sæsonens opsummering, årsmøde, løbspause, spørgeskema) er ikke felter, man vælger. De skal bevares og have en plads i designet. Listen over alt, der ikke må gå tabt, står i [funktionslisten](2026-12-22-forside-grundlag/funktionsliste.md), afsnit (a).

## 3. Rammer, der følger af reglerne

- Titlen er "Dashboard" med holdnavnet på linjen under (22/12, #9447).
- Valgene gemmes på kontoen og følger spilleren mellem enheder (12/11). Dagens valg i `cz-dashboard-layout` flyttes med over. Kontogemmet `userUiPrefs` har et loft på 1.000 tegn, så formatet skal være kort.
- Et felt former sig efter sin egen plads, ikke efter skærmen (container queries).
- Felter kan flyttes med træk, tastatur og knapper. Træk må aldrig være den eneste vej.
- Præcis én guldknap, og aldrig guldtal. 14 px i felterne, 10 px mellem dem. Trykflader på 44 px. Ingen 3D.
- Samme tal og samme kilde som siden, feltet fører til. Linket lander på selve handlingen.
- Har spilleren slået skjulte resultater til, viser forsiden ingen vindere eller placeringer ([#8338](https://github.com/NicolaiDolmer/CyclingZone/issues/8338)). Det virker ikke i dag.
- Feltets `data-dashboard-card` bevares, så brugen kan sammenlignes før og efter ([#8448](https://github.com/NicolaiDolmer/CyclingZone/issues/8448)).

Alle regler, modstrid mellem reglerne, målbare krav og tjeklisten med 25 punkter: [regler og teknik](2026-12-22-forside-grundlag/regler-og-teknik.md).

## 4. Forslag, som ejeren ikke har taget stilling til

**Dagens løb gennem dagen** (vist 22/12, udskudt uden svar). Anbefalingen er:

1. Dagens etaper ligger øverst som knapper, så man kan hoppe mellem dem.
2. Før en etape vises ruten, vejret og eget hold. Bagefter vises den bedste rytter.
3. Et nyt resultat bliver stående, til spilleren har set det, og er markeret som nyt. Derefter skifter feltet til næste etape.
4. Med skjulte resultater står der "Kørt" i stedet for placeringer, og knappen hedder "Se løbet".
5. Når dagen er slut, vises dagens bedste resultat og morgendagens første etape.
6. Et nyt løb på vej viser holdet og "Ret holdet", så længe det kan ændres.
7. På dage uden løb er feltet lavt og viser næste løb.

Alternativerne var at skifte til næste etape en time før start for alle, eller at vise alle etaper på én gang som i dag.

**Forslag fra gennemgangen af GitHub**, der bør med: overbudt på en auktion, siden opdaterer sig selv ([#6522](https://github.com/NicolaiDolmer/CyclingZone/issues/6522)), skadet eller rask igen som nyhed ([#9239](https://github.com/NicolaiDolmer/CyclingZone/issues/9239)), dagens træningskvittering og fristen kl. 24 ([#3924](https://github.com/NicolaiDolmer/CyclingZone/issues/3924)), direkte link til indbakken ([#271](https://github.com/NicolaiDolmer/CyclingZone/issues/271)) og nedtælling til kontraktudløb ([#7250](https://github.com/NicolaiDolmer/CyclingZone/issues/7250)). Hele listen, også det ejeren har **afvist**: [forslag fra GitHub](2026-12-22-forside-grundlag/forslag-github.md).

**Det, spillerne har bedt om**, vigtigste først: find mit resultat med det samme; vis aldrig noget forkert; en kort liste over, hvad jeg skal nu; sig til i god tid, når noget mangler; ikke den samme besked igen og igen; træthed, form og skader uden at åbne hver rytter; hvad gav træningen; tag mig til selve handlen. Flere er trætte af, at udseendet skifter, så ændringen bør komme samlet. Kilderne er private.

## 5. Åbne spørgsmål til ejeren

1. Skal Dagens løb skifte gennem dagen som foreslået i afsnit 4?
2. De 17 felter, der mangler gennemgang eller svar i afsnit 2. Ét ad gangen, med billede.
3. Hvor bred må siden være på computer? Ikke 896 px (afvist 16/11).
4. Hvor ligger tilmeldingskortet, når alt andet kan flyttes? Det skal ses hurtigst muligt og må ikke foldes væk (16/11, [#8282](https://github.com/NicolaiDolmer/CyclingZone/issues/8282)).
5. Årsmøde og sæsonens gang skulle højere op (3/11, [#7626](https://github.com/NicolaiDolmer/CyclingZone/issues/7626)). Gælder det stadig, når spilleren selv vælger?
6. Må træningen have en stribe af dage i træk ([#8782](https://github.com/NicolaiDolmer/CyclingZone/issues/8782)), når #3513 siger ingen streaks?
7. Hvornår skal den nye forside tændes, og skal den gamle kunne vælges i en overgang?

## 6. Tilstande, der ikke er tegnet

Ny spiller fra første dag til første resultat. Tilbage efter pause. Løbspause. Sæsonskifte. Helt stille dag. Mange røde advarsler på én gang. Lyst tema. Venter, fejl og uden net. Alle 18 står i [funktionslisten](2026-12-22-forside-grundlag/funktionsliste.md), afsnit (c).

## 7. Teknik og mål

- Ét samlet kald til forsiden og tidlig hentning ([#8008](https://github.com/NicolaiDolmer/CyclingZone/issues/8008)). I dag 76 kald i 7 runder (lab 13/11). Forslag til mål: højst 2 runder.
- Største indhold synligt på telefon under 2,5 sekunder. Layoutskift under 0,05.
- Glidende overgang fra felt til side som ekstra lag, der ikke må mangle, hvis browseren ikke kan det.
- Felter, spilleren har fjernet, må ikke hente data. Det gør de fleste i dag.

## 8. Rækkefølge

1. Sæsonskiftet 26/12.
2. Holdets logo, trøje og land bygges færdig ([#5115](https://github.com/NicolaiDolmer/CyclingZone/issues/5115)).
3. Resten af felterne gennemgås med ejeren, ét ad gangen, begyndende med Dagens løb.
4. Tilstandene i afsnit 6 tegnes, og hele siden vises på telefon og computer, før og efter.
5. Ejeren siger ja til byggestart. Bygges bag en slukket kontakt og tændes først på et særskilt ja.

## 9. Prøver og billeder

Private, fordi de viser rigtige hold:

- Trykbar prøve, "Din egen forside, prøv den": `https://claude.ai/artifact/CBUSNzKuDbJNt9Tqy7YcGR`
- De tre tidligere bud (slug `089bf227-b92c-4ce8-ad0d-563072b1f40e`). Kendt fejl: Wiśniewski har polsk flag og skal have slovensk.
- Kildefiler og billeder, også `dagens.png` med Dagens løb i seks situationer: OneDrive, `CyclingZone-context/private-handoffs/primaer-2026-12-16/forside/tilpas-prototype/`.
- Spillernes ønsker med kilder: samme mappe, `forside/spillernes-oensker.md`. Må ikke lægges på GitHub.
- Skitserne A, B og C fra november: branchen `claude/8300-dashboard-skitser` (PR #8305).
