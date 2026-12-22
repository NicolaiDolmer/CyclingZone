# cyclingzone-visuals: fælles visuel vejledning

> **Gælder for alt visuelt arbejde, uanset om det udføres af Claude eller Codex:** portrætter, holdtrøjer, hjelme, cykler, løbsvisning, 3D-modeller, bevægelser og illustrationer.
> Ejer-ja 20/12-2026: "Ja lav den nu. 3d kan nok godt være fint på sigt" ([#5113](https://github.com/NicolaiDolmer/CyclingZone/issues/5113), [#8737](https://github.com/NicolaiDolmer/CyclingZone/issues/8737), kommentarer 20/12).
> Indgange: `.claude/skills/cyclingzone-visuals/SKILL.md` (Claude) og `.agents/skills/cyclingzone-visuals/SKILL.md` (Codex). Begge peger hertil. Denne fil er sandheden.

Filen indeholder kun beslutninger, som ejeren allerede har truffet, og hver regel har en kilde. Det, der ikke er besluttet, står under **Åbne punkter** nederst. Her må du hverken gætte eller vælge selv. Spørg ejeren med billeder (AGENTS 37 og TASTE).

Hvis en regel her er i modstrid med en ældre tekst, gælder den nyeste ejerbeslutning. De ældre tekster er markeret som afløst og henviser hertil (rule 38). Der er ikke slettet noget.

## 0. Skabeloner: følg dem, kopiér dem ikke

| Hvad | Fil |
|---|---|
| UI-principper og tjekliste (én gold primary, hairlines, 5 px radius, tabulære tal, stroke-ikoner) | [TASTE.md](TASTE.md) |
| Telefon | [MOBILE_TASTE.md](MOBILE_TASTE.md) |
| Sideskabeloner T1/T2/T3 | [PAGE_TEMPLATES.md](PAGE_TEMPLATES.md) |
| Farver og tokens | [DESIGN_TOKENS.md](DESIGN_TOKENS.md), `docs/design/visual-identity/tokens.json` |
| 2D-UI, ikoner og den flade tegnestil (flat + ink) | [visual-identity/ART_BIBLE.md](visual-identity/ART_BIBLE.md), som nu kun gælder 2D-UI og ikoner (se §1) |
| Logo og wordmark | [../brand/BRAND_BRIEF.md](../brand/BRAND_BRIEF.md) §7 |

## 1. Rytterportrætter

| Regel | Kilde |
|---|---|
| **Stilmål: A2 Blød 3D** fra smagsrunde 2, ark A. Der dømmes mod præcis det billede ("Præcis A2, som på billedet"). | #5113 8/12 15:26Z, 16/12 |
| Reference: `OneDrive/CyclingZone-context/private-handoffs/5113-smag-runde2-2026-12-08/ark-a-realisme-sportskort.png` (felt A2). Forskellen mellem ryttere skal være som ark B, den midterste række (Blød 3D). | #5113 8/12, 16/12 |
| **Én 3D-model pr. rytter**, genereret ud fra et gemt genom og renderet til flade billeder. Trekantsloftet står i §7. | #5113 3/12 (1f), 8/12 13:21Z |
| **Flat + ink gælder ikke portrætter.** Art bible's flade tegnestil gælder kun 2D-UI og ikoner. | #5113 3/12 (1f) |
| Ingen midlertidige ansigter. Spillet venter på den rigtige udgave. Kvalitet går forud for tid, også hvis det tager måneder. | #5113 16/12 |
| Alle ryttere i spillet får et portræt. Hovedet drejer levende på computer, og telefonen viser et stillbillede i første udgave. | #5113 16/12 |
| Vigtigst: spilleren skal kunne se, at "det er MIN rytter". Det er den samme figur i profil, løbsfilm og fejring. Stiliseret, men troværdig: rigtige proportioner og ægte udstyr. | #5113 3/12 (1a-1c) |
| Ansigtet kan aldrig ændres af spilleren. Ældning, holdtrøje og vundne trøjer skifter automatisk. | #5113 3/12 (1e) |
| Hår, skæg og trøjer skal variere mellem ryttere. | #5113 17/12 |

**De seks bindende krav (#5113, 8/12 13:21Z):**
1. **Identitet er hellig.** Den samme rytter kan altid genkendes som præcis den samme, uanset trøje, logo, sponsor, baggrund, hjelm og cykel.
2. **Holdet er ens.** Alle ryttere på et hold bærer samme trøje, sponsorer og hjelm. Det kommer fra holdets livery og tegnes aldrig pr. rytter.
3. **Livsforløb.** Genomet dækker alderen fra 16 år til pension og videre som stab. Ældning styres af parametre: hårgrænse, rynker, gråt hår og kropsbygning efter officiel type.
4. **Drift.** Nye ryttere, ældning og transfers kræver intet manuelt arbejde. Alt genskabes ud fra rytter-id, genom, livery og alder.
5. **Ydelse.** Lister bruger billeder i faste størrelser (24/40/96/256/512) via CDN-cache. Kun profilen og løbsfilmen bruger live 3D (se §7).
6. **Ingen lighed med virkelige personer.**

**Hvem og hvordan:**
- **Kun mandlige ryttere** (bekræftet af ejeren 11/9, #5113).
- **Udseende efter nationalitet.** Hudtone og hårfarve fordeles pr. land, uden stereotyper (ejer 11/9, #5113). Et brud på fordelingen er en fejl (25/11, Takumi Goto).
- Kropsbygning følger den offentlige ryttertype, fx er en klatrer mager og en sprinter kraftigere. Den følger ikke alderen og afslører aldrig skjulte tal (fog of war) (#5113 epic-tekst 10/9, ejer 11/9 og 25/11).
- Humør må kun vises i ansigtet på profilens hero, ikke på små kort (ejer 11/9).

**Åbent (Å9, Å10):** metode 1 (malet oven på 3D) og metode 2 (ren billedmodel med fast trøjelag) er begge stadig i spil (ejer 17/12). Prøven med 12 ryttere køres først efter TASTE-valgene. Hvordan A2-kvaliteten nås i produktion er heller ikke afgjort.

## 2. Holdtrøjer (livery)

| Regel | Kilde |
|---|---|
| Spilleren vælger **2-3 farver og ét af 6-8 faste mønstre**. | #5113/#8737 20/12 nr. 5 |
| **6 enkle mønstre:** ensfarvet, brystbånd, skulderbånd, diagonal, halveret og kontrastærmer. Ejeren valgte "B: 6 enkle". | [#5113 20/12](https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-7884610989) (Å2) |
| **Farverne vælges kun fra en fast palet med 24 farver.** Ejeren valgte "A: Ny palet" 22/12: Hvid `#ffffff`, Sand `#e3cf9f`, Sølv `#bcc3cc`, Grå `#6b7280`, Sort `#101216`, Gul `#ffe03a`, Rav `#f5a800`, Orange `#f26a1b`, Rød `#e0202f`, Vinrød `#7a1626`, Koral `#ff8a7a`, Lyserød `#f9b4d3`, Pink `#f0389a`, Lilla `#6a2c9c`, Lavendel `#ab95ee`, Lyseblå `#5cc0f7`, Blå `#1767e0`, Marineblå `#14285c`, Petrol `#0b7f8c`, Mint `#8fe3c8`, Lime `#b4e02f`, Grøn `#1fa650`, Skovgrøn `#0c4f38`, Brun `#82502a`. Samme palet bruges til logo. Farver til navnet, der ikke kan læses på hovedfarven (kontrast under 3,5), vises ikke. | [#5115](https://github.com/NicolaiDolmer/CyclingZone/issues/5115) 22/12. Fast palet: [#5113 20/12](https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-7884610989) (Å3) |
| **Sponsorer på bryst og ærmer.** Ejeren valgte "B: bryst og ærmer". | [#5113 20/12](https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-7884610989) (Å4) |
| **Trøjen på portrættet tegnes altid fra holdets livery.** Billedmodellen laver kun ansigt og hår. Ejeren valgte "A: altid holdets farver". | [#5113 20/12](https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-7884610989) (Å12) |
| **Holdlogo bygges i spillet:** holdets navn som ordmærke (holdside og løb) og et stramt bogstavmærke på 1 til 3 bogstaver (lister). Ingen dyr, hjerter eller skjolde, og aldrig en kopi af et rigtigt logo. Ejeren valgte "A og B sammen" og godkendte siden "Holdets udseende" med fanerne Farver, Navn, Bogstavmærke, Trøje og Land. | [#5115](https://github.com/NicolaiDolmer/CyclingZone/issues/5115) 22/12 |
| **Ingen logo-upload.** (11/9 nævnte upload som en mulig Pro-funktion senere. Det er ikke besluttet igen.) | 20/12 nr. 5, 11/9 nr. 5 |
| **Samme trøje til hele holdet**, med sponsorer og hjelm fra holdets livery. Den tegnes aldrig pr. rytter. | #5113 8/12 krav 2 |
| Rigtig cykeltrøje med lynlås, krave, holdfarver, mønster og sponsorfelt. | #5113 25/11 |
| Specielle trøjer (gul, grøn, prikket og mester) vises, når rytteren har vundet dem. | #5113 25/11, 3/12 (1e) |
| Trøje-SVG'en er også teksturen. Livery-skabelonen tegnes på 3D-trøjens UV-layout, så den samme fil bruges i lister og på 3D-figuren. | #5113 epic-tekst 10/9 |

## 3. Hjelme og cykler

| Regel | Kilde |
|---|---|
| Hjelmens farver følger liveryen: skallen er primærfarven, ventiler og bånd er sekundærfarven, og kanten er guld. | ART_BIBLE (10/9) |
| Remmene går langs kæben og mødes under hagen, aldrig hen over ansigtet. Skallen må ikke skære ind i hovedet. | ART_BIBLE, #5113 8/12 |
| Holdet vælger hjelmen i livery-designeren. | #5113 3/12 (1e) |
| **Holdet vælger brillerne** i livery-designeren: én model og én glasfarve pr. hold. Ejeren valgte "A: holdet vælger". | [#5113 20/12](https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-7884610989) (Å11) |
| Cyklen er en håndlavet lav-poly-model (glTF). Koden sætter farver, sponsorer og hudtone. | #8737 25/11 nr. 11 |
| Kun aktiver med dokumenteret licens til kommerciel brug (CC0 eller lignende). Navn, version, SHA-256 og kildelink skrives på issuet før brug. | #5113 8/12 |

**ÅBENT (Å1): hjelm på portrættet.** Ejeren har valgt "Portræt uden hjelm" (8/12), indtil der findes et rigtigt landevejshjelm-aktiv. Det står i modstrid med "Altid: hjelm eller cykelkasket" (25/11) og med de fire hjelmtyper a-d i art bible. Ejeren har ikke afgjort, om portrættet skal have hjelm, når et aktiv findes. Indtil da: ingen hjelm på portrættet. Hjelmen hører til løbsfilmen. Tidskørselshjelmen kommer efter livery-mønstrene (11/9).

## 4. Bevægelse på cyklen

- Bevægelser laves i **Blender lokalt** (§8) og vises i løbsfilmen (§5).
- Proportioner og udstyr skal være ægte, uden karikatur (#5113 3/12, 1c).
- Alt andet om bevægelse er ÅBENT (punkt Å7).

## 5. 2D, 2,5D og 3D

| Regel | Kilde |
|---|---|
| **Én løbsvisning, der vokser** trin for trin, i three.js. Der bygges ikke en særskilt 2,5D-udgave. Afløser "2,5D først" (25/11, 20/12). | Ejer 22/12, #5120 |
| **Helikopter er den rolige vinkel.** Kameraet går tæt på ved højdepunkter. | Ejer 22/12, #5120 |
| **Rækkefølge:** ny kerne i løbsmotoren, derefter filmen, begge efter udgivelsen. En enklere udgave vælges automatisk på svage telefoner. | Ejer 22/12, #9614, #5120 |
| **3D kun i løbsvisningen**, og den hentes først, når den skal bruges (lazy). | #8737 25/11 nr. 10, 20/12 nr. 3, 22/12 |
| **Løbsfilmen er kun til at se på.** Spilleren styrer intet i løbet, fordi managerspillet er kernen. | 20/12 nr. 1 |
| UI, ikoner og flader er fortsat 2D efter TASTE. TASTE's anti-reference "3D-render" handler om UI-krom, ikke om portrætter eller løbsfilm. | TASTE, 20/12 |
| Profilen er live 3D. Lister bruger altid billeder. | #5113 8/12 krav 5, epic-tekst |

## 6. Motorens løbsdata er kilden

- Alt, der vises i løbsvisningen, kommer fra motorens tidslinje, ikke fra en selvstændig animation (#5113 epic-tekst, #4916).
- Motoren gemmer hver rytters position i finalen, fx hver 100 m de sidste 10 km. Det sker bag en slukket kontakt og med design og en målt baseline før første PR, og Opus dømmer (20/12 nr. 2).
- Visningen må aldrig afsløre skjulte tal (fog of war) (#5113 epic-tekst).

## 7. Ydelse

| Regel | Kilde |
|---|---|
| **60 fps på en mellemklasse-Android.** | #8737 25/11 nr. 12 |
| **3D må aldrig gøre andre sider langsommere.** three.js hentes kun på de sider, der bruger det. | #8737 25/11 nr. 12, epic-tekst |
| Faste billedstørrelser 24/40/96/256/512 via CDN-cache. Lister er billeder, og kun profil og løbsfilm bruger live 3D (WebGL-kontekstgrænse). | #5113 8/12 krav 5, epic-tekst |
| Under 5.000 trekanter pr. rytter i løbsfilmen med instancing. Profilen må have et højere detaljeniveau. | #5113 epic-tekst, 8/12 |
| Ingen GPU på Vercel eller Railway. Portrætter renderes i batch, når rytteren genereres. | #5113 epic-tekst, #5119 |
| Bundle-gaten i `frontend/bundle-budget.json` gælder, fordi CI håndhæver den. Forholdet til det ældre tal (~1.195 KB) er ikke afgjort. | CI, #5113 8/12 13:42Z |
| Core Web Vitals: LCP <2,5 s, INP <200 ms, CLS <0,1. Intet må blive værre, og der skal være bevis før og efter. | #5113 8/12 13:26Z |

## 8. Værktøjer og aktiver

| Regel | Kilde |
|---|---|
| **Blender lokalt på ejerens pc** til modeller og bevægelser. | 20/12 nr. 6 |
| **Ingen eksterne generatorer**, fx web-tjenester til billede-til-3D. | 20/12 nr. 6 |
| **"Kun selv med AI, ingen kunstner."** | #5113 16/12 |
| Store downloads (fx modelvægte) kræver ejerens ja hver gang. | #5113 14/12, 16/12 |
| Aktiver modelleres ikke i kode, hvis der findes et rigtigt mesh. Kun godkendte kilder bruges, og licensen dokumenteres før brug. | #5113 8/12 |
| Ingen store binære filer i git. Prøver lægges privat i `OneDrive/CyclingZone-context/private-handoffs/`. | #5113 8/12 |

## 9. Sådan arbejder du

- Vis billeder før byg, side om side med referencen (A2 eller TASTE-skabelonen), i 512, 96 og 40 px. Rammer om det, der afviger. Ejeren vælger (#5113 8/12, AGENTS 37).
- Udseendet godkendes før rørledning og målinger (#5113 8/12 13:56Z, rodårsag).
- Hvis kilderne er i modstrid (web.dev, TASTE eller denne fil), skal du stoppe og spørge med 2-3 muligheder og en anbefaling (#5113 8/12 13:26Z).

## Åbne punkter (ikke besluttet)

Her må du ikke vælge selv. Hvert punkt afgøres med TASTE-metoden: 2-4 rigtige billeder eller mockups side om side med en anbefaling. Ejeren vælger ét punkt ad gangen, og først derefter skrives valget ind ovenfor med dato og kilde.

| # | Punkt | Det, der står i dag |
|---|---|---|
| Å1 | Hjelm på portrættet | 8/12 "uden hjelm" (indtil der findes et aktiv) mod 25/11 "altid hjelm eller cykelkasket" |
| Å6 | Omgivelser i løbsfilmen: landskab, lys og vejr | Kameraet er valgt (afsnit 5). Resten vises på en stilprøve |
| Å7 | Bevægelser på cyklen | Ingen konkrete krav besluttet |
| Å8 | Hjelmtyper i løbsfilmen | Fire 2D-typer a-d fra 10/9. Om de samme skal findes i 3D, er ikke besluttet |
| Å9 | Polygonniveau mod A2 | 3/12 sagde lav-poly, og 8/12/16/12 sagde "præcis A2" (blød). Ikke afstemt |
| Å10 | Portrætmetode | Metode 1 og 2 er begge i spil (17/12). Prøven med 12 ryttere køres efter TASTE-valgene |

## Afløste regler (markeret, ikke slettet)

| Gammel tekst | Afløst af |
|---|---|
| ART_BIBLE / visual-identity-handoff: "Flat + ink" som portrætstil | #5113 3/12 (1f) og 8/12. Gælder nu kun 2D-UI og ikoner |
| #8737 nr. 9: "2D illustreret nu" for portrætter | #5113 3/12, 8/12 og 16/12: A2 Blød 3D |
| TASTE: "3D-render" som anti-reference | Gælder UI-krom, ikke portrætter og løbsfilm (20/12) |
| BRAND_BRIEF §7.5: "no 3D bevels" | Gælder logoet, ikke spillets 3D-figurer |
| 11/9: logo-upload som Pro-funktion senere | 20/12 nr. 5: ingen logo-upload |
| 25/11: briller "fra genomet" | [#5113 20/12](https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-7884610989) (Å11): holdet vælger |
| #5113 epic-tekst: "AI image-to-3D til stive objekter" | 20/12 nr. 6: ingen eksterne generatorer; lokal AI kun med ejer-ja (16/12) |
