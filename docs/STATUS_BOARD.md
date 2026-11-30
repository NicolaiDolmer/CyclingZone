# STATUS BOARD

> **GENERERET FIL - rediger den ALDRIG i haanden.**
> Kilde: `gh pr list` / `gh issue list` (live) + [`docs/FEATURE_REGISTRY.yml`](FEATURE_REGISTRY.yml)
> Regenerér: `node scripts/generate-status-board.mjs`

169 features i FEATURE_REGISTRY.yml: live 139 · dormant 8 · building 11 · spec 1 · idea 2 · retired 8.

## 1) Lige nu (merge-koe)
Aabne PR'er, ikke draft. Tilstand er CI (`statusCheckRollup`) - "roed" er en fejlet check. "DIRTY" er en aegte merge-konflikt (`mergeStateStatus`). GitHubs `mergeStateStatus: BLOCKED` (manglende review) taeller IKKE alene som roed (se slutrapport).

- #8859 feat(ux): U23 og junior tydeligt overalt, hvor løb vises (Refs #8853) (1d) — groen
- #8843 chore(deps): bump the frontend-minor-patch group across 1 directory with 13 updates (0d) — roed
- #8835 feat(7884): Angrib på - motor, gem og skærm bag slukket kontakt (Refs #8828) (0d) — DIRTY
- #8827 feat(training): W1 v2 Program-fane + rettelser af Codex-fund (Refs #8813, #7947) (0d) — DIRTY
- #8745 feat(design): eksisterende temaer som DTCG-tokens (#8737) (0d) — roed
- #8692 test(season): bevar PG17-generalprøven til sæsonskiftet (Refs #7325) (0d) — roed
- #8734 perf(nav): genbrug akademisynlighed og spillerflag pr. session (#8709 A) (0d) — groen

## 2) Ejerens beslutninger
**Issues (`needs-decision` / `needs-design`):**

- #930 [Epic] Staff & manager-rolle som direktør (ansatte, sportsdirektører, læger, fysioterapeu… (179d)
- #961 Kontekstuel hjaelp: omraade-specifikt FAQ-link overalt (banner -> ikon, progressive) (179d)
- #1148 [Epic] World history & Club Museum — records, legends, rivalries and season stories (173d)
- #1154 [Epic] Rider personality & club relationship — roles, ambition, loyalty and rebuilding (173d)
- #1177 Holddynamik-dybde: vejkaptajner + mentor + erfaring (172d)
- #1239 [Design] Board-DNA og holdfokus v2: sportslige fokus-typer, nationalitet, egen avl (171d)
- #3924 [ux] Traenings-foelelsen: dagens kvittering + fremskridts-oejeblikke (ejer-godkendt desig… (102d)
- #4025 [design] Oekonomisiderne: alt for meget tekst paa fladen - flyt manualprosa til Hjaelp, b… (100d)
- #4109 Ejer-direktiv 21/8: Planlaegning-fladen - for mange faner og klik, anti-AI-slop-gennemsyn (99d)
- #4122 [design] Forfattede loeb: de loeb der baerer identitet skal kunne skrives ned, ikke udled… (98d)
- #4630 [community] Værksted for træningsprogrammer: del, find, kopiér og kommentér andres progra… (87d)
- #5087 [design] Samlet Game Design Document og fortsat designinterview (79d)
- #5101 [løb] Indsatskort pr. rytter efter løbet: ordre, hændelser, dom (GDD D-036, efter v4-flip) (79d)
- #5104 [onboarding] Mål afstanden fra tilmelding til et nyt holds første løb (forudsætning for D… (79d)
- #5106 [omdømme] Netværksudvidelse: løbs-omdømme (dynamisk prestige oven på race_class) og perso… (79d)
- …og 45 mere

**PR'er der venter paa "ejer-go" (label eller PR-body):**

- #8679 fix(training): kompensation for sene ryttere via kompensationsvejen (Refs #8606) (2d) — groen

## 3) Bygget men ikke merget
**Draft-PR'er:**

- #8670 fix(training): adskil løbsudvikling fra træning (Refs #8476) (4d) — groen
- #8740 fix(8073): større Tilbage-trykfelt på rytter- og holdprofil (3d) — groen
- #8743 fix(ui): stabilisér træningsvalg og markér som læst (#8714) (2d) — groen
- #8701 fix(marketing): vis den aktuelle spil-UI på forsiden (2d) — groen
- #8765 feat(patch-notes): saml beta-noter efter kategori (2d) — roed
- #8679 fix(training): kompensation for sene ryttere via kompensationsvejen (Refs #8606) (2d) — groen
- #8832 feat(design): navigationsmenuen efter TASTE v2 (hierarki A, ikoner, Spejder under Marked)… (2d) — groen
- #8871 feat(planning): brosten og grus paa etapeprofilen (Refs #8609) (1d) — groen
- #8826 fix(planning): samlet planlægningsside + sæson-linser med Codex-fund rettet (Refs #8811) (1d) — DIRTY
- #8883 fix(email): S6 mail 1 med ny træning og udvikling i front og nyt hero (Refs #8396) (1d) — groen
- #8889 feat(prognose): trend-prognosen klar til tænding - synligt skøn, hukommelse i DB (Refs #8… (0d) — groen

**Ikke-draft med roed tilstand:**

- #8843 chore(deps): bump the frontend-minor-patch group across 1 directory with 13 updates (0d) — roed
- #8745 feat(design): eksisterende temaer som DTCG-tokens (#8737) (0d) — roed
- #8692 test(season): bevar PG17-generalprøven til sæsonskiftet (Refs #7325) (0d) — roed

## 4) Ikke bygget
`claude:todo`, ingen aaben PR endnu. Sorteret efter priority-label, saa alder.

- #1819 Opfølgning efter præmie ÷20: bekræft økonomi-coherence + ryd backup (158d)
- #2557 [balance/HØJ] LIVE drift i race v3: hold-dominans (share4+) RØD 3 dage i træk + favorit-w… (134d)
- #2770 [build] Sub-2: Dybe konkurrencer — passage-ordener (KOM/point) + bonussekunder (130d)
- #2840 Løn skal være dagsbaseret (rigtige dage) — engangstræk ved sæsonstart gør sent købte rytt… (128d)
- #3426 [balance] Nedkørsel vejer for tungt: 30-50 sek tabt på korte nedkørsler + for mange bjerg… (114d)
- #3511 [perf] Bestyrelsens resultatqueries: gentagne opslag og dyr query-plan på dashboard og må… (113d)
- #3564 [design] Progressionskæden samlet: potentiale 1-99, lofter pr. ryttertype, træningsscore,… (111d)
- #4010 Supabase-hærdning: realtime-MalformedJWT, sponsor-sweep, offset-paginering og getUser() p… (100d)
- #4511 [billing/moms] EU-privatkunder bogfoeres momsfrit paa konto 1050 - forkert under 10.000 E… (89d)
- #4512 [billing] Abonnement udloeber uden fornyelsessti - current_period_end passerer mens CHECK… (89d)
- #4514 [billing/HOEJ] Kunde havde ubetalt faktura i 23 dage med fuld Pro-adgang - ingen alarm no… (89d)
- #4521 Ejer-direktiv 31/8: SSOT for patch notes (site + Discord) + efterkontrol siden 28/8 - foe… (89d)
- #4850 [Epic] Traening pr. loebsdag - loebsdagen bliver tick-enheden, live senest S4 28/9 (ejer-… (84d)
- #4914 [engine-v4] Kalibreringspakke foer flip: holdspil-gab, M12 all_out/grupetto, feltsprednin… (83d)
- #4964 [growth] Launch-kohorten holder 28,6 % mens etablerede holder 86,8 % - og signups faldt 2… (82d)
- …og 926 mere

## 5) Faerdigt
`claude:done` men stadig aabne — skal lukkes.

- #7474 [bug] Graduerings-sweep: to samtidige ticks afgjorde 7 ryttere to gange (dobbeltbesked) 1… (27d)
- #7536 [balance] Løbsdatoer med lette etaper giver mindre træthed end ren træning, så formen stå… (26d)
- #8110 [board] Årsmandat-kørslen og andre bestyrelsesveje rammer stadig parkerede hold (16d)
- #7868 [ux] Siden husker hvor du var + links fra indbakken til præcis etape/rytter (21d)
- #6940 [motor] Gruppetto-ordre: ingen udbrud, energibesparelse efter etapetype (ejer-løfte 1/10) (39d)
- #7964 [bestyrelse] Vision-milepæl +20% kan ikke nås, fordi tidligere sæsoner ikke tælles (egoma… (18d)
- #8188 [bug] Monument-bonus står på 0, selvom holdet har 3 monument-resultater (spiller 14/11) (13d)
- #8190 [bug] Træningsvisningen viser præcis 100 % hos flere hold (spiller 14/11) (13d)
- #6299 [investigation] 'Work'-ordren ser ud til at angribe uden 'try the break' + 27 mand i udbr… (53d)
- #7290 [motor] Motoren kører bakkerne fra højdeprofilen (trin 2 af #7289) (32d)
- #8070 [design] Dagens designregler skrives ind i TASTE.md og PAGE_TEMPLATES.md (ejeren godkende… (16d)
- #8361 Sæson-dokumentaren: rival fra forkert pulje + sprog uden for tonen (rettes uge 48) (11d)
- #8388 [fix] [taktik] Løbssiden v6: Taktik-fanen afslører placering og 'sat' på en kørt etape, m… (11d)
- #6515 [ux] Gule prikker for patch notes og roadmap huskes pr. enhed, ikke pr. bruger (egomadsen… (47d)
- #8003 [perf] Ranglisten venter ~13 min efter et løb, før beregningen starter (17d)
- …og 98 mere
