# STATUS BOARD

> **GENERERET FIL - rediger den ALDRIG i haanden.**
> Kilde: `gh pr list` / `gh issue list` (live) + [`docs/FEATURE_REGISTRY.yml`](FEATURE_REGISTRY.yml)
> Regenerér: `node scripts/generate-status-board.mjs`

175 features i FEATURE_REGISTRY.yml: live 146 · dormant 7 · building 11 · spec 1 · idea 2 · retired 8.

## 1) Lige nu (merge-koe)
Aabne PR'er, ikke draft. Tilstand er CI (`statusCheckRollup`) - "roed" er en fejlet check. "DIRTY" er en aegte merge-konflikt (`mergeStateStatus`). GitHubs `mergeStateStatus: BLOCKED` (manglende review) taeller IKKE alene som roed (se slutrapport).

- #9244 fix(race): ingen rytter kommer ind i et løb på en afregnet dato (#9231 opfølgning) (0d) — groen

## 2) Ejerens beslutninger
**Issues (`needs-decision` / `needs-design`):**

- #930 [Epic] Staff & manager-rolle som direktør (ansatte, sportsdirektører, læger, fysioterapeu… (187d)
- #961 Kontekstuel hjaelp: omraade-specifikt FAQ-link overalt (banner -> ikon, progressive) (187d)
- #1148 [Epic] World history & Club Museum — records, legends, rivalries and season stories (181d)
- #1154 [Epic] Rider personality & club relationship — roles, ambition, loyalty and rebuilding (181d)
- #1177 Holddynamik-dybde: vejkaptajner + mentor + erfaring (180d)
- #1239 [Design] Board-DNA og holdfokus v2: sportslige fokus-typer, nationalitet, egen avl (179d)
- #3924 [ux] Traenings-foelelsen: dagens kvittering + fremskridts-oejeblikke (ejer-godkendt desig… (110d)
- #4025 [design] Oekonomisiderne: alt for meget tekst paa fladen - flyt manualprosa til Hjaelp, b… (108d)
- #4109 Ejer-direktiv 21/8: Planlaegning-fladen - for mange faner og klik, anti-AI-slop-gennemsyn (106d)
- #4122 [design] Forfattede loeb: de loeb der baerer identitet skal kunne skrives ned, ikke udled… (106d)
- #4630 [community] Værksted for træningsprogrammer: del, find, kopiér og kommentér andres progra… (95d)
- #5087 [design] Samlet Game Design Document og fortsat designinterview (87d)
- #5101 [løb] Indsatskort pr. rytter efter løbet: ordre, hændelser, dom (GDD D-036, efter v4-flip) (87d)
- #5104 [onboarding] Mål afstanden fra tilmelding til et nyt holds første løb (forudsætning for D… (87d)
- #5106 [omdømme] Netværksudvidelse: løbs-omdømme (dynamisk prestige oven på race_class) og perso… (87d)
- …og 67 mere

**PR'er der venter paa "ejer-go" (label eller PR-body):**

- #9222 fix(training): giv det ukendte pas fra et aflyst løb tilbage (Refs #6490) (0d) — DIRTY
- #9247 fix(race): startlisten ejer datoen atomisk (#9231 fund 3) (0d) — groen
- #9249 fix(race): holdte etapeløb giver alarm og frigives kun med ejerens godkendelse (Refs #924… (0d) — groen
- #9244 fix(race): ingen rytter kommer ind i et løb på en afregnet dato (#9231 opfølgning) (0d) — groen

## 3) Bygget men ikke merget
**Draft-PR'er:**

- #9210 feat(push): højst én push pr. slags frist pr. dag (Refs #8784) (1d) — groen
- #9222 fix(training): giv det ukendte pas fra et aflyst løb tilbage (Refs #6490) (0d) — DIRTY
- #9246 fix(race-v6): løbsfilmen åbner i mål, når resultatet allerede er set (Refs #8383) (0d) — groen
- #9247 fix(race): startlisten ejer datoen atomisk (#9231 fund 3) (0d) — groen
- #9249 fix(race): holdte etapeløb giver alarm og frigives kun med ejerens godkendelse (Refs #924… (0d) — groen

**Ikke-draft med roed tilstand:**

- ingen

## 4) Ikke bygget
`claude:todo`, ingen aaben PR endnu. Sorteret efter priority-label, saa alder.

- #2557 [balance/HØJ] LIVE drift i race v3: hold-dominans (share4+) RØD 3 dage i træk + favorit-w… (142d)
- #2770 [build] Sub-2: Dybe konkurrencer — passage-ordener (KOM/point) + bonussekunder (138d)
- #2840 Løn skal være dagsbaseret (rigtige dage) — engangstræk ved sæsonstart gør sent købte rytt… (136d)
- #3426 [balance] Nedkørsel vejer for tungt: 30-50 sek tabt på korte nedkørsler + for mange bjerg… (122d)
- #3511 [perf] Bestyrelsens resultatqueries: gentagne opslag og dyr query-plan på dashboard og må… (121d)
- #3564 [design] Progressionskæden samlet: potentiale 1-99, lofter pr. ryttertype, træningsscore,… (119d)
- #4010 Supabase-hærdning: realtime-MalformedJWT, sponsor-sweep, offset-paginering og getUser() p… (108d)
- #4511 [billing/moms] EU-privatkunder bogfoeres momsfrit paa konto 1050 - forkert under 10.000 E… (97d)
- #4512 [billing] Abonnement udloeber uden fornyelsessti - current_period_end passerer mens CHECK… (97d)
- #4514 [billing/HOEJ] Kunde havde ubetalt faktura i 23 dage med fuld Pro-adgang - ingen alarm no… (97d)
- #4521 Ejer-direktiv 31/8: SSOT for patch notes (site + Discord) + efterkontrol siden 28/8 - foe… (97d)
- #4850 [Epic] Traening pr. loebsdag - loebsdagen bliver tick-enheden, live senest S4 28/9 (ejer-… (92d)
- #4914 [engine-v4] Kalibreringspakke foer flip: holdspil-gab, M12 all_out/grupetto, feltsprednin… (91d)
- #4964 [growth] Launch-kohorten holder 28,6 % mens etablerede holder 86,8 % - og signups faldt 2… (90d)
- #5382 [balance] Dobbelthop mellem divisioner efterlader hold uden oekonomisk fodfaeste (79d)
- …og 980 mere

## 5) Faerdigt
`claude:done` men stadig aabne — skal lukkes.

- #7474 [bug] Graduerings-sweep: to samtidige ticks afgjorde 7 ryttere to gange (dobbeltbesked) 1… (35d)
- #8110 [board] Årsmandat-kørslen og andre bestyrelsesveje rammer stadig parkerede hold (23d)
- #6940 [motor] Gruppetto-ordre: ingen udbrud, energibesparelse efter etapetype (ejer-løfte 1/10) (47d)
- #7964 [bestyrelse] Vision-milepæl +20% kan ikke nås, fordi tidligere sæsoner ikke tælles (egoma… (26d)
- #8190 [bug] Træningsvisningen viser præcis 100 % hos flere hold (spiller 14/11) (21d)
- #6299 [investigation] 'Work'-ordren ser ud til at angribe uden 'try the break' + 27 mand i udbr… (60d)
- #7290 [motor] Motoren kører bakkerne fra højdeprofilen (trin 2 af #7289) (40d)
- #8361 Sæson-dokumentaren: rival fra forkert pulje + sprog uden for tonen (rettes uge 48) (19d)
- #8520 [6110] G3a: XP efter afstand til P, logaritmisk pris, ingen grænse pr. dato (16d)
- #8306 [planlægning] Browserens luk-advarsel kender ikke en ugemt taktik-kladde (20d)
- #8153 [bug] En rytter, der frigives midt i et etapeløb, forsvinder fra løbet uden spor (CYCLING… (23d)
- #7557 [bug] Holdet jagter udbruddet trods ordren "leave the chase to others" (Tour of South Aus… (33d)
- #7389 [bug] Volta Algarvia: 102 ryttere skiftet ud efter etape 1 - entry-generatorens fallback… (37d)
- #7034 [ops] Backend-image bygges i GitHub Actions til GHCR, så Railway-build-nedbrud ikke bloke… (45d)
- #7032 [ux] Nationalitet som flag på mobil + vis nationalitet på Evner og Udvikling under Mit ho… (45d)
- …og 61 mere
