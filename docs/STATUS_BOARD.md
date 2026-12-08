# STATUS BOARD

> **GENERERET FIL - rediger den ALDRIG i haanden.**
> Kilde: `gh pr list` / `gh issue list` (live) + [`docs/FEATURE_REGISTRY.yml`](FEATURE_REGISTRY.yml)
> Regenerér: `node scripts/generate-status-board.mjs`

177 features i FEATURE_REGISTRY.yml: live 146 · dormant 7 · building 13 · spec 1 · idea 2 · retired 8.

## 1) Lige nu (merge-koe)
Aabne PR'er, ikke draft. Tilstand er CI (`statusCheckRollup`) - "roed" er en fejlet check. "DIRTY" er en aegte merge-konflikt (`mergeStateStatus`). GitHubs `mergeStateStatus: BLOCKED` (manglende review) taeller IKKE alene som roed (se slutrapport).

- ingen

## 2) Ejerens beslutninger
**Issues (`needs-decision` / `needs-design`):**

- #930 [Epic] Staff & manager-rolle som direktør (ansatte, sportsdirektører, læger, fysioterapeu… (189d)
- #961 Kontekstuel hjaelp: omraade-specifikt FAQ-link overalt (banner -> ikon, progressive) (188d)
- #1148 [Epic] World history & Club Museum — records, legends, rivalries and season stories (182d)
- #1154 [Epic] Rider personality & club relationship — roles, ambition, loyalty and rebuilding (182d)
- #1177 Holddynamik-dybde: vejkaptajner + mentor + erfaring (181d)
- #1239 [Design] Board-DNA og holdfokus v2: sportslige fokus-typer, nationalitet, egen avl (180d)
- #3924 [ux] Traenings-foelelsen: dagens kvittering + fremskridts-oejeblikke (ejer-godkendt desig… (111d)
- #4025 [design] Oekonomisiderne: alt for meget tekst paa fladen - flyt manualprosa til Hjaelp, b… (109d)
- #4109 Ejer-direktiv 21/8: Planlaegning-fladen - for mange faner og klik, anti-AI-slop-gennemsyn (108d)
- #4122 [design] Forfattede loeb: de loeb der baerer identitet skal kunne skrives ned, ikke udled… (107d)
- #4630 [community] Værksted for træningsprogrammer: del, find, kopiér og kommentér andres progra… (96d)
- #5087 [design] Samlet Game Design Document og fortsat designinterview (88d)
- #5101 [løb] Indsatskort pr. rytter efter løbet: ordre, hændelser, dom (GDD D-036, efter v4-flip) (88d)
- #5104 [onboarding] Mål afstanden fra tilmelding til et nyt holds første løb (forudsætning for D… (88d)
- #5106 [omdømme] Netværksudvidelse: løbs-omdømme (dynamisk prestige oven på race_class) og perso… (88d)
- …og 58 mere

**PR'er der venter paa "ejer-go" (label eller PR-body):**

- ingen

## 3) Bygget men ikke merget
**Draft-PR'er:**

- ingen

**Ikke-draft med roed tilstand:**

- ingen

## 4) Ikke bygget
`claude:todo`, ingen aaben PR endnu. Sorteret efter priority-label, saa alder.

- #2557 [balance/HØJ] LIVE drift i race v3: hold-dominans (share4+) RØD 3 dage i træk + favorit-w… (144d)
- #2770 [build] Sub-2: Dybe konkurrencer — passage-ordener (KOM/point) + bonussekunder (139d)
- #2840 Løn skal være dagsbaseret (rigtige dage) — engangstræk ved sæsonstart gør sent købte rytt… (137d)
- #3426 [balance] Nedkørsel vejer for tungt: 30-50 sek tabt på korte nedkørsler + for mange bjerg… (124d)
- #3511 [perf] Bestyrelsens resultatqueries: gentagne opslag og dyr query-plan på dashboard og må… (122d)
- #3564 [design] Progressionskæden samlet: potentiale 1-99, lofter pr. ryttertype, træningsscore,… (120d)
- #4010 Supabase-hærdning: realtime-MalformedJWT, sponsor-sweep, offset-paginering og getUser() p… (109d)
- #4511 [billing/moms] EU-privatkunder bogfoeres momsfrit paa konto 1050 - forkert under 10.000 E… (98d)
- #4512 [billing] Abonnement udloeber uden fornyelsessti - current_period_end passerer mens CHECK… (98d)
- #4514 [billing/HOEJ] Kunde havde ubetalt faktura i 23 dage med fuld Pro-adgang - ingen alarm no… (98d)
- #4521 Ejer-direktiv 31/8: SSOT for patch notes (site + Discord) + efterkontrol siden 28/8 - foe… (98d)
- #4850 [Epic] Traening pr. loebsdag - loebsdagen bliver tick-enheden, live senest S4 28/9 (ejer-… (93d)
- #4914 [engine-v4] Kalibreringspakke foer flip: holdspil-gab, M12 all_out/grupetto, feltsprednin… (92d)
- #4964 [growth] Launch-kohorten holder 28,6 % mens etablerede holder 86,8 % - og signups faldt 2… (92d)
- #5382 [balance] Dobbelthop mellem divisioner efterlader hold uden oekonomisk fodfaeste (80d)
- …og 985 mere

## 5) Faerdigt
`claude:done` men stadig aabne — skal lukkes.

- #7474 [bug] Graduerings-sweep: to samtidige ticks afgjorde 7 ryttere to gange (dobbeltbesked) 1… (36d)
- #8110 [board] Årsmandat-kørslen og andre bestyrelsesveje rammer stadig parkerede hold (25d)
- #6940 [motor] Gruppetto-ordre: ingen udbrud, energibesparelse efter etapetype (ejer-løfte 1/10) (49d)
- #7964 [bestyrelse] Vision-milepæl +20% kan ikke nås, fordi tidligere sæsoner ikke tælles (egoma… (28d)
- #8190 [bug] Træningsvisningen viser præcis 100 % hos flere hold (spiller 14/11) (22d)
- #8361 Sæson-dokumentaren: rival fra forkert pulje + sprog uden for tonen (rettes uge 48) (20d)
- #8306 [planlægning] Browserens luk-advarsel kender ikke en ugemt taktik-kladde (21d)
- #7034 [ops] Backend-image bygges i GitHub Actions til GHCR, så Railway-build-nedbrud ikke bloke… (46d)
- #7032 [ux] Nationalitet som flag på mobil + vis nationalitet på Evner og Udvikling under Mit ho… (47d)
- #5843 [bug] Ejer-direktiv 27/9: U23- og juniorløbene kan ikke ses før, under eller efter - hvor… (71d)
- #7860 [løbsside] Resultater: én ren fuld liste (30d)
- #8561 [7456] Program R5: henter/tom/fejl, Kassér ændringer og kvalitetsrettelser (16d)
- #4321 [growth] PostHog (EU) som analytics-lag: kanal-attribution, funnels, retention + MCP-adga… (102d)
- #7233 [ux] JR/U23-mærke bag rytternavnet på Mit Hold, som i træningstabellen (cybersimon 25/10) (42d)
- #7137 [feature] Ejer-direktiv 23/10: ranglisten skal vise sejre (samlede, klassikere, i alt) (44d)
- …og 60 mere
