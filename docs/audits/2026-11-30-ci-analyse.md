# CI-analyse 30/11 (#8944 punkt 4b)

Kun læsning: ingen workflows er ændret. Tal fra GitHub Actions-historikken 23/11–30/11 (`gh run list` / `gh api .../actions/runs`), branch protection på `main` og koden i `.github/workflows/`, `scripts/merge-queue.ps1`, `scripts/lib/league-check.ps1`, `.githooks/`. Ingen spillertal.

## Kort svar

| Spørgsmål | Svar |
|---|---|
| Mangler vi noget? | Ja, tre ting som de bedste har: (1) GitHub selv håndhæver reglerne, ingen kan merge udenom; (2) migrationer testes mod en rigtig database før prod; (3) flaky tests registreres og sættes i karantæne. |
| Har vi for meget? | Ja, støj mere end kvalitet: 68 workflows, ~12.000 linjer YAML, ~31.400 kørsler på 7 dage. Et byggestop-check der stadig kører efter byggestoppet blev slukket, 7 planlagte jobs der fejler uden at nogen reagerer, og mange små ét-trins-workflows der hver venter på en runner. |
| Er det bygget rigtigt? | Kvaliteten af de enkelte checks er høj. Men håndhævelsen sidder i vores egne scripts, ikke i GitHub, og en PR venter typisk 24 min på CI (p90: 62 min). |
| #8935 | Bekræftet. Merge-køens script stoppede den, men GitHub ville ikke have stoppet den, og `auto-merge`-labelen tjekker slet ikke review-gaten. |

## 1. Fundet fra #8935: hvor sidder vagten?

Forløb på #8935 (30/11, UTC):

- 13:06: review-gate **rød** på HEAD `47ffc8ea` (Codex-review ikke færdigt).
- 13:10: Codex poster **2 × P1** (juniorreservation, offentlig tærskel) + 1 × P2.
- 13:30: merge-køen standser PR'en (kategori "ejer-go").
- 16:26–16:41: rettelser pushes, Claude-review-markør, review-gate grøn på `1e8cf990`.
- 17:08: merget.

PR'en var altså **rød i ca. 3,5 time med uløste P1-fund**. Det, der holdt den tilbage, var `scripts/lib/league-check.ps1` (merge-køens egen regel) og ejer-go-kategorien, ikke GitHub.

Hvorfor GitHub ikke er vagten:

1. `review-gate` står **ikke** blandt de 29 påkrævede checks på `main`.
2. `enforce_admins: false`, og **alle** merge-veje bruger `gh pr merge --admin` (`merge-queue.ps1`, `auto-merge.yml`). `--admin` springer *hele* branch protection over, også de 29 påkrævede checks. De 29 checks er derfor i praksis vejledende på GitHub-niveau; de håndhæves kun fordi scriptet selv tjekker `gh pr checks --required`.
3. Grunden til `--admin` er kravet `require_code_owner_reviews` + 1 godkendelse: ejeren er eneste CODEOWNER og kan ikke godkende egne PR'er, så kravet kan aldrig opfyldes ad normal vej (`auto-merge.yml` linje 12–24).
4. `auto-merge.yml` (labelen `auto-merge`) venter på påkrævede checks, `frontend-smoke` og et `review`-check, men **ikke på review-gate**. En PR uden risiko-label med rød review-gate ville blive merget. (Labelen bruges sjældent: 111 af 113 kørsler på 7 dage blev sprunget over.)
5. Enhver session med ejerens token kan køre `gh pr merge --admin` direkte og omgå alt.

Hvad de bedste gør: påkrævede checks gælder også administratorer og bots; ingen fast bypass. Godkendelseskrav, der ikke kan opfyldes, erstattes af et check (her: review-gate), og merges sker gennem GitHubs egen merge-kø eller auto-merge uden `--admin`.

## 2. Tal fra Actions-historikken (23/11–30/11)

| Mål | Værdi |
|---|---|
| Workflows | 68 filer, ~12.000 linjer YAML (`ci.yml` alene 1.772) |
| Kørsler på 7 dage | ~31.400 (heraf ~2.450 udløst af kommentarer, ~2.280 af `workflow_run`) |
| Påkrævede checks på `main` | 29 (review-gate er ikke med) |
| CI pr. PR-kørsel | p50 **23,6 min**, p90 **62,2 min** |
| Job-kø (venter på runner) | p50 1,1 min, p90 **7,8 min**, max 19 min (stikprøve: 537 jobs) |
| Små ét-trins-workflows | kører ~1,5 min, men p90 ~10–12 min fra start til slut: ventetid på runner |
| Længste CI-job | `build-determinism-two-builds` 10,8 min, `frontend-build (standard)` 7,7 min, `backend-test-shard` 7,5 min |
| Rød CI på PR | 14 % af færdige CI-kørsler. Stikprøve af 25 røde: rigtige fejl (frontend-tests, typecheck, backend-tests, guards), ikke infrastruktur |
| Genkørsler | 81 genkørsler, **61 blev grønne** ved genkørsel (Playwright 8 af 11, CI 5 af 12): tegn på flaky tests |
| Playwright | `retries: 1` i CI: en test der fejler første gang og består anden gang tæller som grøn |
| `main` rød efter merge | CI rød 9 gange på `main` på 7 dage; Feature-register-check 7; typecheck-baseline 4 |
| Planlagte jobs der fejler | Quality Inbox 8/8, Plan-hul-tjek 2/2, Drift Monitor 4/8, Frontend freshness 3/21, ugentlig styringsrapport, stale branches, triage age guard, weekly engine drift |
| Altid/næsten altid sprunget over | Claude Code 1000/1000, Update snapshots 112/113, Auto-merge labeled 111/113, Dependabot auto-merge 795/807, Til dørs 905/1000, League-size audit 700/1000, review-gate 700/1000 (kommentar-udløst) |
| Byggestop-check | Byggestoppet er slukket (25/11), men checket kørte ~1.190 gange på 7 dage (20 røde) |
| CodeQL | Kun på push til `main` + ugentligt: 210 kørsler á ~13 min. Kører **ikke** på PR'er, så fund kommer først efter merge |
| Actions-cache | 10,5 GB brugt af 10 GB loft: GitHub smider caches ud løbende |
| Pris | 0 kr (offentligt repo, `ubuntu-latest`). Den reelle pris er ventetid: gratis-planen giver 20 samtidige jobs |

## 3. Hvad der er godt (behold)

- Bred dækning af egne regler: 29 påkrævede checks, i18n-, sikkerheds-, RLS-, grant- og FK-audits, patch notes, perf-gate (Lighthouse), build-determinisme.
- Secret-scan i både pre-commit og CI (`gitleaks`), dependency review, actions pinned til SHA.
- review-gate er hærdet korrekt (`pull_request_target`, script fra `main`, kan ikke forfalskes af PR'en).
- Sharding: backend i 3 dele, e2e efter en datastyret plan, med ét samle-check som required.
- Restore-drill (månedlig), deploy-verify efter deploy, cron-proof.
- Hooks dublerer CI (ingen regel lever kun som hook), undtagen branch-guard-markøren, som er en lokal procesregel og hører til lokalt.

## 4. Prioriteret forbedringsliste

| # | Forbedring | Gevinst | Pris | Anbefaling |
|---|---|---|---|---|
| 1 | **GitHub som vagt**: review-gate som påkrævet check, slå `enforce_admins` til, erstat det umulige code-owner-krav med review-gaten, og merge uden `--admin` (GitHubs merge-kø eller auto-merge). Indtil da: `auto-merge.yml` skal kræve grøn review-gate eller slettes. | Ingen vej udenom; lukker #8935-hullet og label-hullet | ½–1 dag; merge-tog og auto-merge skal omskrives; koordineres med merge-sikkerhedssporet | **Ja, først** |
| 2 | **Migrationer mod rigtig Postgres i PR**: Postgres-container med prod-skemaet (kun skema, ingen data), kør migrationen to gange (idempotens) + simple forespørgsler. I dag er der kun statisk lint, og `auto-migrate` rammer prod direkte efter merge. | Fanger migrationsfejl før prod | 1–2 dage, ~3 min pr. PR med migration, 0 kr | **Ja** |
| 3 | **Ryd alarmerne**: hver af de 8 planlagte jobs der fejler, enten repareres eller slettes. Én fejlende kørsel → ét issue til én ejer. | Rød betyder noget igen | ½ dag | **Ja** |
| 4 | **Flaky-register**: test der består ved retry → automatisk issue + karantæne-mærke; ugentlig top-5. I dag ligger flake-rapporten kun som artefakt. | Rød = rigtig fejl; færre genkørsler (61 på en uge) | 1 dag | **Ja** |
| 5 | **`main` altid grøn**: test PR'en mod nyeste `main` før merge (GitHubs merge-kø; `merge_group` findes allerede i 9 workflows). Hænger sammen med nr. 1. | Ingen "hvem brækkede main" (9 røde CI på `main` på 7 dage) | Følger med nr. 1 | **Ja, sammen med 1** |
| 6 | **Skær støj**: slet byggestop-checket (eller sluk det til det tændes igen), saml de små ét-trins-guards i ét workflow med ét checkout og én install, flyt CodeQL til PR'er (kun kodestier) + ugentligt. | Kortere kø-tid (p90 7,8 min), mindre støj, færre checks at holde styr på | 1–2 dage; required-check-navne skal flyttes med omhu | Ja, efter 1–4 |
| 7 | **Hurtigere CI**: kør `build-determinism-two-builds` kun når build-opsætningen ændres eller i merge-køen; del build mellem frontend-varianter. Mål: p90 under 20 min. | p50 24 → ~15 min, p90 62 → ~25 min (skøn) | 1 dag | Senere |
| 8 | **Cache under loftet**: færre cache-varianter, ryd gamle nøgler. | Stabile installs | 1 time | Ja, lille |

## 5. Sammenligning med branchens bedste

| Praksis | Store live-service-spil / SaaS | CyclingZone i dag |
|---|---|---|
| Påkrævede checks gælder alle, også admins | Standard | Nej: alle merges via `--admin` |
| Merge-kø der tester mod nyeste `main` | Standard (GitHub merge queue, Mergify, Bors) | Eget script; `strict: false` |
| Migrationer mod kortlivet database i PR | Standard | Kun statisk lint |
| Flaky-karantæne med ejer | Standard | Retry skjuler, rapport som artefakt |
| CI-tid som mål (SLO) | p90 ofte < 15–20 min | p90 62 min, intet mål |
| SAST på PR | Standard | CodeQL kun efter merge |
| Alarmer med ejer, døde jobs slettes | Standard | 8 planlagte jobs røde uden reaktion |
| Perf-budget i CI | Almindeligt | Ja (Lighthouse perf-gate) |
| Secret-scan, dependency review, pinned actions | Standard | Ja |
| Restore-drill | De bedste | Ja (månedligt) |

## 6. Ejerens prioritering (30/11)

1. Luk `--admin`-hullet (nr. 1 + 5): merge-sikkerhedssporet, PR #8949 (live review-gate i auto-merge og merge-kø; ejeren gemmer branch protection-indstillingerne; fjernelse af `--admin` i en opfølgnings-PR).
2. Migrationer mod rigtig Postgres i PR (nr. 2).
3. Ryd de røde planlagte vagter (nr. 3).
4. Flaky-register (nr. 4).
5. Derefter støj-oprydning (nr. 6), cache (nr. 8) og hurtigere CI (nr. 7).
