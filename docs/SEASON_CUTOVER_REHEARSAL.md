# Generalprøve af sæsonskiftet i GitHub Actions

Workflow: `.github/workflows/season-cutover-rehearsal.yml`. Kode: `scripts/season-rehearsal/`. Refs #9302, #9704, #9431.

Prøven kører hele skiftet på en engangskopi af produktionen i GitHubs maskine. Produktionen læses én gang og ændres aldrig. Kopien slettes med maskinen.

## Sådan køres den

Actions → **Season cutover rehearsal** → Run workflow på `main`.

- `case`: én prøve ad gangen (tabellen nedenfor).
- `refs`: grene eller fulde SHA'er, der flettes oven på main i maskinen. Deres migrationer køres kun på kopien. En fork kan ikke bruges. Har to grene ændret den samme prøvefil, beholdes den første, for prøvefiler køres ikke her. Enhver anden konflikt stopper kørslen.

| Prøve | Hvad den viser |
|---|---|
| `P0` | Værktøjet selv. Ingen hemmelighed og ingen rigtige data |
| `K1` | Hele skiftet uden afbrydelse, kontroltal og tid pr. trin |
| `G5` | Manglende S7-kalender: må ikke åbne, og kan fortsætte bagefter |
| `G6`, `G6B` | Stop og genoptag efter hvert trin og midt i et trin, delt i to |
| `G8` | "Træn nu" før, under og efter skiftet (kræver #9720) |
| `G10` | Form, træthed og skader nulstilles præcis én gang |
| `G11` | Gradvis aldring tændt og slukket (kræver #9740) |
| `G12` | Åbne auktioner hen over skiftet: slukket venter skiftet på dem; tændt kører det, helt igennem og stoppet halvvejs, med gradvis aldring tændt samtidig (kræver #8875) |
| `RT` | `rider_track_8737` tændt og slukket giver samme skifte og samme løb: en flad etape, en bjergetape, en enkeltstart og et endagsløb |
| `RS` | En etape stoppes lige efter, at resultatet er gemt, og spillet gør den færdig: midt i et etapeløb og på sidste etape (`race_stage_atomic_resume_9615`, #9615). Ingen skifter; se [Afbrudt etape](#afbrudt-etape-rs) |
| `S1` | `G12`, `G11`, `G10`, `G5` og `G8` på én kopi |
| `S2` | `K1`, `G6` og `G6B` på én kopi |
| `S3` | Alle otte prøver fra `S1` og `S2` på én kopi, med auktioner hen over skiftet og gradvis aldring tændt samtidig |

`S1` og `S2` henter kopien og gør den klar én gang. Derefter begynder hver prøve fra præcis det udgangspunkt: databasen, de gemte kopier, filerne og uret stilles tilbage. En rød prøve, eller en fejl i selve værktøjet, stopper ikke de næste. Hvert resultat står under sin egen prøves navn (`G12-V12`), mens linjer med `S1` eller `S2` gælder kopien og klargøringen. Læs linjerne med `S1` og `S2` først: er én af dem rød, kan prøverne nedenunder ikke stå alene som bevis. Fejler et trin i klargøringen, står alle prøver som "ikke prøvet". Tiderne for `K1` kan være lidt højere her, end når den kører alene. `P0` spiller sine trin to gange og efterlader rod imellem, så den viser, at udgangspunktet stilles tilbage. `S1` og `S2` kan køre samtidig, hver med sin egen kopi.

`S3` viser det spil, spillerne får ved skiftet. `auctions_cross_season_8875` og `gradual_aging_8531` tændes på kopien, før den første gemte udgave, så de er tændt i alle otte prøver. Produktionen ændres ikke, og alle andre kontakter er som i produktionen, da kopien blev hentet. `G11` og `G12` slukker selv kontakten i den del, der viser det slukkede. Hvert trin og hvert krav er det samme som i `S1` og `S2`. Lige før hvert skifte læser `W03` begge kontakter tilbage og er rød, hvis en af dem er slukket. Hver prøve slutter med `W04`, som er rød, hvis kontakterne ikke er tændt, eller hvis det seneste skifte ikke brugte dem. `X02` og `X03` viser hvilket af de to. Er de ikke tændt fra starten, stopper klargøringen, og alle prøver står som "ikke prøvet".

## Det, den offentlige log viser

Kun linjer af formen `K1-A01 | bestået | 0 brud | 12 s`. Linjen bygges af en fast liste (`outer/report.mjs`), og al anden tekst smides væk. Fejltekster, navne, id'er og beløb kommer aldrig ud. Den rå log slettes med maskinen.

Koden fra grenene vælger selv antallene. Derfor kan hvert kendt nummer kun vises én gang pr. trin, og tallet stopper ved 9.999. Flet kun grene, du stoler på.

## Sikkerhed

- Kun manuel start fra `main`. Ingen artifacts, cache eller `services:`.
- `SUPABASE_DB_URL` findes kun i dump-trinnet. Det kører kode fra `main` i en skrivebeskyttet forbindelse.
- Pakkerne installeres i en engangscontainer, for grenenes egne npm-indstillinger kan starte et program.
- Databasen har intet netkort og ingen log. `N01`-`N11` beviser spærringen, før data læses ind, og igen til sidst.
- Private beskeder, forum, feedback, sporing, maillog, gamle sikkerhedskopier og alle køer til mail, push og Discord hentes uden indhold (`outer/dump.mjs`). Skemaerne ved siden af `public`, som spillets funktioner bruger, hentes også uden rækker (`HELPER_SCHEMAS`). Laver en migration et nyt skema, skal det med på den liste; en prøve bliver rød, hvis det mangler. Mailadresser, Discord-navne og brugernavne fjernes lige efter indlæsningen (`outer/anonymise.sql`). `V03` leder efter dem i alle tabeller under en million rækker, også i fritekst og JSON. Før koden fra grenene kører, skrives de ændrede tabeller om, og dump-filen og databasens ændringslog slettes, så de gamle værdier ikke ligger tilbage.
- `outer/` styrer maskinen og kommer altid fra `main`, når der er rigtige data. `inner/` og spillets kode kommer fra det flettede træ og kører kun i den lukkede container.

## Kontrolnumre

| Nummer | Betydning |
|---|---|
| `N01` | Modprøve: en almindelig container kan nå nettet. Ellers beviser resten intet |
| `N02`-`N03` | Lukket container: intet netkort, ingen rute |
| `N04`-`N09` | DNS, web/mail/database, UDP, IPv6, værtsmaskinen og metadata-adressen kan ikke nås |
| `N10`-`N11` | Den lokale database og API svarer; værtens adresse var kendt |
| `P01` | Plads nok på disken |
| `V01`-`V03` | Indlæst uden fejl: tabeller og data; nøgler og regler; stikprøve af indhold og anonymisering |
| `U01` | Databasens ur følger det flyttede ur. "Ikke prøvet" = kun spillets ur er flyttet |
| `U02`, `U03` | Databasen kan starte med det flyttede ur; uret følger med. Er begge bestået, men `U01` ikke, er det tidsgrænserne, der ikke virker |
| `L01`-`L06`, `R01`-`R04` | Kun `P0`. Værktøjet: 1.000 rækker pr. svar, 60 sekunders grænse, net afvist, hårdt stop, frisk kopi, rent udgangspunkt i anden runde. Lækprøven: falske værdier afvist, råbt i den rå log, ikke i den offentlige, ingen databaselog |
| `R05` | De plantede brud, som kontrollerne ikke opdagede |
| `S01`-`S12` | Hvad stoppede et trin: net, tidsgrænse, lås, dublet, anden databaseregel, SQL-fejl, bevidst afvisning, API, manglende fil, kodefejl, andet, spillet afviste den nye sæsons kalender |
| `W01`-`W04` | Kun `S3`, selve trinnene: tænd auktioner, tænd aldring, begge er tændt, beviset sidst i hver prøve |
| `X01` | Kontroller, der ikke kunne køres |
| `X02`, `X03` | Kun `S3`. Hvor mange af de to kontakter spillet ikke læser som tændt; hvor mange af dem det seneste skifte ikke brugte (ingen pause for auktionerne, ingen plan for aldringen) |
| `X47`-`X49` | Selve værktøjet fejlede: ugyldigt resultat, ugyldig linje, stoppet |

### Trin

Tallet er delprøven (10 og op), og bogstavet er trinnet: `O` værktøjets eget trin, `L` stoppet med vilje, `U` prøvet igen med det samme, `P` skiftet, `V` kontrollerne, `R` sammenlignet med den hele kørsel. Rækkefølgen står i `make-scenarios.mjs`. Linjerne fra et trin står lige over trinnets egen linje.

`G6` (11-17) og `G6B` (17-22): 10 hel kørsel. Stoppet efter: 11 stilling, 12 op- og nedrykning, 13 sæsonafslutning, 14 sæsonstart, 15 åbning, 16 træthed, 17 i `G6` midt i sæsonstart (efter aldringen), 17 i `G6B` skader, 18 form, 19 sponsormål. Midt i: 20 sæsonafslutning, 21 aldringen, 22 op- og nedrykning. Aldringen ligger før trætheden, så stoppet hedder `middle:fatigue`; `I11` kræver, at nogle ryttere var ældet ved stoppet og flere efter genoptagelsen. `G11` (14-17) gør det samme med gradvis aldring tændt.

**Rød af kendt grund:** spillet skriver først rytternes historik og beskeden om pension efter den sidste rytter, og kun for dem, der blev ældet i samme kørsel. Efter et stop midt i aldringen (`G6B` 21 og `G11` 17) må `M12` og `M20` derfor være røde, men kun for ryttere fra før stoppet. `I10` tæller alt, der har en anden grund, og skal være grøn: antallet af manglende rækker skal passe præcis med rytterne fra før stoppet, nye computerryttere medregnet, og der må ikke være en eneste række for meget, fx en besked sendt to gange. Alt andet rødt er en ny fejl.

### Skiftet

| Nummer | Betydning |
|---|---|
| `A01` | Den nye sæson er åben, og svaret var "gennemført" |
| `A02`-`A04`, `A13` | Sæsonernes status og dato; alle kvitteringer sat; ét gennemført skifte i loggen; ingen fase med fejl |
| `A05`, `A06` | Afvist, mens en anden har skiftet; ikke åbnet uden kalender: alt før åbningen blev gjort færdigt, og spillets egen kalenderkontrol afviste |
| `A07`-`A09` | Før kl. 17: antal ting, der mangler; svaret er "vent"; intet skrevet |
| `A10`-`A11` | Samme kald igen: allerede åben; intet skrevet |
| `A12`, `A14` | Et planlagt stop skete ikke; genoptaget og åben |
| `T01`-`T10` | Tid pr. trin: stilling, op- og nedrykning, sæsonafslutning, sponsormål, træthed, skader, form, sæsonstart, åbning, færdiggørelse |
| `T11`-`T13` | Tid i alt; efterarbejde; længste enkelte kald |
| `Q01`-`Q03` | Kald over 15 sekunder; forsøg på at nå nettet; databaseopslag over 15 sekunder. `Q01` og `Q03` kan skyldes en langsom maskine |

### Resultatet

| Nummer | Betydning (antal brud) |
|---|---|
| `C01`-`C04` | Seniorgrupper 1-2-4-4; hold uden gruppe; hold i nedlagt gruppe; grupper over 24, der er vokset |
| `D01`-`D03` | Udløbne kontrakter på hold; pensionerede på hold; ryttere, der mistede deres hold med gyldig kontrakt |
| `E01`, `F01`, `F02` | Trupper over 60; forældede auktioner; salg af ryttere, holdet ikke har |
| `G01`-`G04` | Bestyrelse: gamle mandater åbne; to nye mandater; konsekvens uden udløb; to konsekvenser |
| `H01`-`H03` | Kalender: datoer og tider; grupper (senior, U23 og junior) uden etaper; over 5 løbsdage på en dato |
| `H05`-`H07` | Kalenderen blev bygget: senior, U23, junior |
| `I01`, `I02` | Løn ændret uden ny kontrakt; markedsværdi ændret |
| `K01`-`K05` | Skader tilbage; træthed, form og skader er ikke reglen brugt præcis én gang; manglende træningsplaner |
| `K06`-`K09` | Saldo uden posteringer; dobbelte posteringer; dobbelt udvikling; nye nødlån, eller et hold spærret på grund af løn (ja eller nej, ikke hvor mange) |
| `K10`-`K13` | Kopien er klar: løb og træningsdatoer lukket; åbne datoer efter skiftet; træning i den nye sæson for tidligt |
| `M01`-`M12` | Rækker, der er anderledes end i den hele kørsel: hold, ryttere, form, evner, posteringer, stillinger og grupper, bestyrelse, udvikling, marked og lån, planer, historik, beskeder |

### Træning (`G8`) og aldring (`G11`)

| Nummer | Betydning |
|---|---|
| `K20`-`K21` | Tryk før skiftet: gik ikke igennem; et tryk mere ændrede noget, eller trykket ændrede ryttere på andre hold |
| `K22` | Tryk under skiftet, der ikke fik svaret "sæsonen åbner" |
| `K23`-`K24` | Tryk efter åbningen: som `K20`-`K21` |
| `K25`-`K28` | Efter natten: hold, der ikke har fået det, delprøven kræver (se "Natten i `G8`"); træning i forkert sæson; ryttere, der er glemt eller ikke har dagens løbsdage præcis én gang; ingen trænede |
| `M20`-`M22` | Evner, form og karakterer er anderledes, end hvis ingen havde trykket. De tre hold, der trykkede før skiftet, skal være anderledes og tælles kun, hvis de ikke er (se "Natten i `G8`") |
| `I10`-`I11` | Aldring slukket: planer findes alligevel; intet fald at sammenligne med |
| `I12`-`I16` | Aldring tændt: ingen plan; fald nu plus plan er ikke faldet ved slukket; faldet for tidligt; plan for pensionerede eller computerhold; datoer uden for sæsonen |

Optællingen efter skiftet (`countAfterSeasonSwitch.mjs`) køres i `G12` (`V12`, helt skifte) og `G11` (`V18`, stoppet midt i aldringen) med scriptets egne funktioner. Kopien fra før skiftet ligger uden navne i kørslens mappe og forsvinder med maskinen. I de to trin betyder numrene:

| Nummer | Betydning |
|---|---|
| `R01`, `R02` | Pensionerede ryttere, hvis manager ikke fik besked; beskeder sendt to gange |
| `R03`, `R05` | Ældede ryttere uden punkt på kurven; ryttere, der aldrig blev ældet |
| `I10` | Ryttere fra computerhold, skiftet lukkede: optællingen er uenig med databasen ("ikke prøvet", hvis ingen hold blev lukket) |
| `I11` | Optællingen svarede ikke 0, eller der var ingen at tælle før eller efter skiftet |

`V18` kræver rettelsen i #9822. Uden den mangler en genoptaget aldring beskeder og punkter, og `R03`, `I11` og måske `R01` bliver røde.

### Auktioner (`G12`)

De auktioner, der er åbne i produktionen på dagen, åbnes igen på kopien, og én af hver slags lægges til. `D01` tæller her kun udløbne kontrakter uden åben auktion, og `F01` kun auktioner med en pensioneret rytter. Når alle auktioner er afregnet, kontrolleres `D01`, `K06` og `K07` igen uden undtagelser. Aldringens `I12` og `I14`-`I16` kontrolleres også; `I13` kræver en kørsel med slukket aldring og hører til `G11`.

Nye computerryttere får tilfældige id'er i skiftet, og id'et afgør, om de stopper med det samme (slid) eller får en aldringsplan. `M03` og `M04` måler derfor slid og planer for de ryttere, der fandtes før skiftet, og `M02` tæller, om lige mange nye ryttere har enten slid eller plan. Når to skift sammenlignes, er `M20` rytternes historik fra skiftet, og den skal være ens. `M21` (slid) og `M22` (planer) viser, hvor meget de nye rytteres rækker afviger. De to er kun til oplysning og står altid som "ikke prøvet". `I13` regner også kun på ryttere fra før skiftet. I `G8` betyder de samme tre numre det, der står i tabellen ovenfor.

| Nummer | Betydning |
|---|---|
| `B01` | Slukket: skiftet ventede ikke på auktionerne, eller gik i gang alligevel |
| `B02` | Slags auktioner, der ikke kunne laves på kopien, eller for få åbne auktioner. Så beviser resten mindre |
| `B04`, `B05` | I pausen: bud, automatisk bud eller ny auktion blev ikke afvist; en auktion blev afregnet eller ændret |
| `B06` | Efter åbningen: auktioner, der er lukket, har ny pris eller ny fører, slutter for tidligt, eller er flyttet uden grund eller til et forkert tidspunkt |
| `B07` | Der er nye nødlån (ja eller nej, ikke hvor mange) |
| `B09` | Holdet uden penge er ikke under nul, eller dets bud blev ikke afvist på grund af pengene |
| `B10` | Mindst ét hold fik spærret transfers uden at være over gældsloftet, eller fik beskeden om det (ja eller nej, ikke hvor mange) |
| `B11` | Auktioner, der ikke blev afregnet, hvor vinderen ikke har rytteren, eller hvor en fører mistede handlen af anden grund end plads i truppen eller sælgerens minimum |
| `B12` | Auktioner, hvor køberen ikke betalte netop én gang, sælgeren ikke fik pengene netop én gang, bankens garantipris eller prisen for et udløbet akademitilbud mangler, eller penge gik til et forkert hold, med et forkert beløb eller uden et salg |
| `B13` | Kontrakter, der udløb under auktionen: solgt uden ny kontrakt, eller usolgt og stadig på holdet |
| `B14` | Afregningen en gang til ændrede noget |
| `B15` | Mindst én rytter, der ikke var på auktion, skiftede hold, blev fri eller fik ny kontrakt, mens auktionerne blev gjort op, eller da 10-minutters-oprydningen kørte bagefter (ja eller nej, ikke hvor mange) |
| `T14` | Hvor længe auktionerne var lukket |
| `L11`-`L22` i forberedelsen (`S1`, `S2`, `S3`) | Hvor en holdsession fejlede, da træningen fra dagens løb blev givet. Rækkefølgen står i `PLACES` i `inner/raceday.mjs`; `L22` er et ukendt sted. `S01`-`S12` ved siden af er fejlens slags. Antallet er sessioner |

### Løb (`RT`)

| Nummer | Betydning |
|---|---|
| `J01`-`J03` | Etaper, der ikke blev kørt; uden resultat eller startliste; uden tidslinje, eller hvor positionssporet ikke passer til kontakten. Enkeltstarten skal aldrig have et spor |
| `J04`-`J06`, `J14` | Tid for hele etapen: flad, bjerg, enkeltstart, endagsløb (hvor også løbets afslutning køres) |
| `J07`-`J09`, `J15` | Tid for 100 gange at skrive etapens tidslinje: flad, bjerg, enkeltstart, endagsløb. 5 s = 0,05 s pr. gang |
| `J10`-`J11` | Trinnet, der kører løbene: kontakten slukket, tændt |
| `J12`, `J13` | Hold, hvis point i stillingen ikke er dem fra løbene; der var uheld at sammenligne (ellers "ikke prøvet") |
| `J16`, `J17` | Kontakten tændt: etaper, hvor tidslinjen er over 0,1 s langsommere at skrive pr. gang; etaper, hvor sporet ikke når mål eller ikke kan læses |
| `M30`-`M35` | Rækker, der er anderledes med kontakten tændt: resultater, tidslinje, uheld og form, startlister og stilling, løbet selv og motorens input, øjeblikke, passager, løbsdage, træningsbelastning, karriere og omdømme. Er tallet ikke 0, køres den slukkede prøve to gange, før sporet får skylden |

### Afbrudt etape (`RS`)

Prøven bruger løb og intet skifte. Den har derfor sin egen klargøring (`prepares.RS` i `make-scenarios.mjs`) og kan køre på en kopi fra enhver løbsdag i sæson 7. Uret går kun frem: 1 minut fra start og 16 minutter efter hvert stop, for en død servers greb om etapen gælder i 15 minutter. Start den ikke, mens der køres løb, og ikke sent på aftenen: en etape kan ikke køres, når dens dato er ved at blive lukket.

Løbet er et seniorløb med mindst tre etaper og mindst to tilbage. Et løb, produktionen selv er begyndt på, vælges først. Etapen køres først uden stop. Derefter køres den samme etape fra det samme udgangspunkt og stoppes hårdt i det øjeblik, databasen har svaret, at resultatet er gemt. Spillets egen løbsplanlægger spørges så to gange: den skal gøre etapen færdig første gang og intet gøre anden gang.

| Trin | Situation |
|---|---|
| `J10`, `J11` | Uden stop: en etape midt i løbet; den sidste etape, hvor løbet også afsluttes |
| `L11`-`U11`, `R11` | Midt i løbet, kontakten tændt: stoppet, kontrolleret, genoptaget, sammenlignet med `J10` |
| `L12`-`U12` | Modprøve, kontakten slukket: tidslinjen skal mangle bagefter. Ellers kan prøven ikke se fejlen |
| `L14`-`U14`, `R14` | Sidste etape, kontakten tændt, sammenlignet med `J11` |

| Nummer | Betydning i `RS` |
|---|---|
| `J01` | Etapen uden stop blev ikke kørt helt færdig, eller løbet kunne ikke bringes frem til den |
| `J02` | Efter stoppet: resultatet er ikke gemt |
| `J03` | Efter genoptagelsen: tidslinjen mangler |
| `J12` | Efter stoppet: markøren er ikke, som kontakten siger, eller tidslinjen var der allerede, så stoppet kom for sent |
| `J13` | Planlæggeren gjorde ikke etapen færdig præcis én gang, markøren blev stående, eller løbets status er forkert |
| `J16` | Løb på kopien, der allerede har en markør. Skal være 0, før kontakten tændes i produktionen |
| `J17` | Modprøven: tidslinjen manglede ikke, eller planlæggeren tog etapen op alligevel |
| `I10` | Beskederne til managerne er ikke præcis de samme som uden stop (en mangler, eller en er sendt to gange). "Ikke prøvet", hvis ingen fik besked |
| `M30`-`M35` | Rækker, der er anderledes end uden stop, som i `RT` |
| `X02` | Kontakter, spillet ikke læser, som prøven kræver: `race_stage_atomic_resume_9615`, `race_finalize_resumable_enabled` og `race_stage_timeline` |

Beskeden til Discord er ikke med. Et stop andre steder i etapen og ungdomsløb er ikke prøvet her. Motorens gemte input til fejlsøgning (`race_stage_engine_inputs`) skrives ikke ved en genoptagelse og sammenlignes ikke.

### Natten i `G8`

`K25` stiller ét krav til hvert hold med en manager, der var aktiv, da sæsonen sluttede. Hold, som skiftet selv parkerer, er med: de skal også have sæsonens sidste træning.

| Trin | Situation | Krav |
|---|---|---|
| `V11`, `V16` | Normal nat kl. 00.05, alle startlister er gemt | Alle hold med ryttere er helt færdige |
| `V12`, `V20` | Hold uden ryttere efter skiftet | Hver rytter er væk, fordi kontrakten udløb, eller rytteren stoppede. Ingen træning står åben for holdet |
| `V17` | Kl. 00.05, én division mangler startlister | Et hold venter, hvis en af dets ryttere er udtaget til et af løbene, også når holdet er rykket ud af divisionen i skiftet, eller hvis assistenten kunne have udtaget en. Det gælder kun ryttere, hvis belastning fra etapen ikke er bogført endnu. Alle andre er færdige, også de parkerede |
| `V18` | Kl. 02.05, samme nat | Alle har trænet, og ingen to gange |
| `V19` | Samme nat | Netop de hold, der ventede, skal gennemgås, og kun af den grund. Ingen andre |

Et tryk på "Træn nu" før kl. 17 regnes fra formen før nulstillingen, og natten regnes fra formen efter. Ejeren har accepteret forskellen (23/12). `M20`-`M22` kræver derfor, at hvert af de tre hold, der trykkede før skiftet, har en forskel i form, træthed eller skader, og at ingen andre ryttere har nogen forskel. En rask rytter, der stadig er på et af de tre hold, skal have sine rækker begge gange; hvor stor forskellen er, bliver ikke bedømt. Én undtagelse: har manageren selv sat reglen "hvil over denne træthed", kan en træt rytter hvile hele datoen efter trykket og træne om natten, fordi trætheden da er nulstillet. Han må mangle dagens karakterer (`M22`), men kun hvis spillets egen kvittering viser reglen på alle datoens løbsdage. Prøven stopper, hvis dagens træning ikke er sat til at blive afregnet kl. 24.

**Åbent:** `G8` er ikke bestået endnu. Både den normale nat og natten med manglende startlister skal først være vist på en kopi.

## Kendte huller

- Cloudflare, Supabase Auth, `supautils` og `safeupdate` er ikke med.
- Maskinen er en anden end produktionens, og ingen spillere er på samtidig. Tiderne er et skøn.
- UDP og IPv6 har ingen modprøve, fordi GitHubs maskine ikke altid har dem. Beviset er, at der hverken er netkort eller rute.
- Løb, der ikke er kørt endnu, sættes som færdige uden resultater. Stillingen er derfor dagens, og ingen er tilmeldt et løb uden resultat.
- Hold og ryttere, som skiftet selv opretter, tælles, men sammenlignes ikke mellem to skifter. I `RT` starter løbene fra det samme åbnede skifte, så dér sammenlignes alle. `K02`-`K04` er uden computerhold.
- `RT` kører kun første etape af fire seniorløb, og uden beskeder til spillerne. Følger databasens ur ikke med (`U01`), er spærringerne for dagens startliste ikke prøvet.
- Ældning, der falder om natten (tidligst 28/12), og træning samme nat er ikke prøvet sammen. Aldringens egne regler (`I12`, `I14`-`I16`) prøves kun i `G11` og `G12`.
- `RS` prøver ét løb, to etaper og ét sted at stoppe.
- `G8` prøver ni hold på knappen og alle hold om natten.
- `G12` byder gennem databasen og ikke gennem knappen på siden. De ryttere, spillet pensionerer ved skiftet, er ikke på auktion i prøven. Garantisalg til banken lægges ikke til, for spillet opretter dem ikke længere; har produktionen en åben, kontrolleres betalingen.
