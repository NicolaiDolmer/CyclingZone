# Klassementsrating uden nedkørsel: tænding og slukning (#9006)

Kontakten er én linje: `GC_RATING_WITHOUT_DESCENDING` i `backend/lib/weights/gcRatingSwitch9006.ts`. Den styrer den viste klassementsrating, bedste rolle, prognosen og søndagens værdier. Serveren læser den direkte, og siden bygges af den. Evner, talent, træning, nye ryttere og løbsmotoren bruger den ikke.

**Løn:** Med lønmodellen v4 ændrer kontakten ingen løn. Er `level1` (#9003) valgt, følger løngrundlaget klassementsratingen, så nye aftaler kan blive dyrere eller billigere. Løbende kontrakter ændres ikke. Mål det, og spørg ejeren, før begge er tændt.

**Tænding kræver ejerens ja til netop den.** Server og side udgives hver for sig, så der er en kort overgang, hvor en rytter kan have to ratings. Sider, der allerede er åbne, viser den gamle rating, til de genindlæses.

## Hvornår

Aldrig hen over søndag kl. 14 (værdierne), kl. 24 (træningen), et løb eller et sæsonskifte. Afsæt mindst en time uden noget af det. Værdierne flytter sig først den følgende søndag.

## Tænd

1. Lav en PR, der kun gør dette:
   - Sæt kontakten til `true`.
   - Kør `node scripts/generate-ability-registry.mjs`, så siden får samme opskrift. CI fejler, hvis det glemmes.
   - Læg patch noten i `frontend/src/data/patch-notes/pending/`. Den ligger klar privat i `balance-internals/9006-marked-3112/`.
   - Ret "slukket" i PROGRESSION_RULES, ECONOMY_RULES og RIDER_GENERATION.
   - De frosne prøver kender begge stillinger og skal ikke ændres.
2. Kør scriptet som tørkørsel fra PR-grenen, og læs antallet. Det skriver intet:
   `infisical run --env=prod --silent -- node scripts/dev/bestRoleRefresh9006.mjs` (fra `backend/`).
3. Merge. Notér klokkeslættet for den første udgivelse.
4. Hent main, og vent tre minutter efter, at serveren er skiftet, så den gamle server er lukket.
5. Kør scriptet med `--apply --backup=9006-roller-foer.json`. Det nægter selv, til både serveren (`/health`, feltet `gcRatingWithoutDescending`) og siden (`/version.json`) bruger den tændte kontakt. Nægter det, så vent og prøv igen. Afbrydes det halvvejs, så kør igen med et nyt navn til `--backup`, og gem begge filer.
6. Kør tørkørslen igen. Kun ryttere uden evner må stå som planlagt.
7. Skriv overgangens længde på issuet: fra den første udgivelse til scriptets `finishedAt`.
8. Kopiér sikkerhedskopien fra `balance-internals/` til den fælles private mappe.

Prognosen pr. ryttertype skrives om ved den næste timekørsel. Indtil da vises listen ikke.

## Sluk igen

1. Lav en PR, der sætter kontakten til `false` og kører `node scripts/generate-ability-registry.mjs`. Rul ikke hele #9006 tilbage, for scriptet skal bruges.
2. Merge, og vent som ved tænding. Samme tidspunkter skal undgås.
3. Læg sikkerhedskopien fra tændingen i `balance-internals/` i det worktree, du kører fra. Kør scriptet med den som bevis på, at kontakten har været tændt:
   `... bestRoleRefresh9006.mjs --apply --turned-off-after=9006-roller-foer.json --backup=9006-roller-slukket.json`
   Rollerne regnes ud fra evnerne i dag med den gamle opskrift. Kopien skrives ikke tilbage, for rytterne kan have trænet siden.
4. Har en søndag kørt med kontakten tændt, følger værdierne først tilbage den næste søndag. Handler, der er lavet imens, kan ikke fortrydes.
