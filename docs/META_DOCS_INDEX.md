# Doc reference index (on-demand)

Læs disse docs på behov — de auto-loader ikke. Indekset er flyttet hertil fra `CLAUDE.md` (Phase 4 af `scalable-wobbling-blossom` plan, 2026-05-14) for at slanke cold-start.

| Doc | Læs hvornår |
|---|---|
| [Mobilstandarden](design/MOBILE_TASTE.md) | Tabeller, filtre og rækkehandlinger på telefon |
| `docs/GAME_DESIGN_DOCUMENT.md` | Samlet GDD og kritisk designinterview (udkast fra 10/9). Genoptag via `docs/design/gdd/SESSION_LOG.md`; beslutninger i `DECISIONS.md`, gennemgangens dækning i `COVERAGE.md`. Udkastet erstatter endnu ingen område-SSOT |
| `docs/GUARDRAILS_CORE.md` | Issue har `needs-contract` eller `shared-refactor` label |
| `docs/GUARDRAILS.md` (fuld) | Nye datakontrakter · IA/naming-valg · shared runtime-refactors · features med flere plausible produktmodeller |
| `docs/HOOKS.md` | Hooks-konfiguration ændres |
| `docs/GUARD_INVENTORY.md` | Guard-dækning, aktivering, bevisdatoer og per-PC selvtest (#5065) |
| `docs/ARCHITECTURE.md` | Cross-domain refactor |
| `docs/DOMAIN_REFERENCE.md` | Domænegrænse-spørgsmål |
| `docs/FEATURE_REGISTRY.yml` | **SSOT for "hvad er live":** én post pr. kernefunktion med state, prod-flag, SSOT, epic og verifikationsdato. Opdateres i samme PR som et flag-flip eller en feature-luk (hard rule 30 (e), #4921) |
| `docs/FEATURE_STATUS.md` | Runtime-state usikker. **GENERERET** fra registret (`node scripts/generate-feature-status.mjs`) - rediger den aldrig i hånden |
| `docs/STATUS_BOARD.md` | "Hvad er næste" på tværs af GitHub + registret. **GENERERET** live (`node scripts/generate-status-board.mjs`) - rediger den aldrig i hånden (#5674) |
| `docs/archive/feature-status-narrative-2026-09.md` | Den gamle prosa-status (frosset 6/9-2026, historik) |
| `docs/archive/feature-status-slice-07a.md` … `feature-status-slice-07h.md` | Historisk implementationsdetail og acceptance-arkiv for Economy Overhaul slice 07a–07h |
| `docs/CONVENTIONS.md` | Naming/style-spørgsmål |
| `docs/GITHUB_WORKFLOW.md` | GitHub-workflow eller agent-loop spørgsmål |
| **SSOT'er — læs dit områdes fil FØR arbejde (hard rule 30, #4221)** | |
| `docs/DASHBOARD_RULES.md` | **SSOT for dashboardet:** fuld bredde er undtagelsen (der ER et to-kolonne-grid) · rækkefølge med ejer-historik pr. issue · Clarity-tal (94,65 % scroll-dybde) · tjekliste før nyt modul · **ny forside:** `docs/superpowers/specs/2026-12-22-tilpasselig-forside-design.md` |
| `docs/FORUM_RULES.md` | **SSOT for forummet:** diagnosen (usynligt, ikke dødt) · låste designvalg (opbakning ikke emoji, ingen notifikation ved alle opslag) · datamodel + RLS · den åbne Discord-rolle-beslutning (#4235, 15/9) |
| `docs/CALENDAR_RULES.md` | Kalenderen: de to akser, tæthed, GT-regler, terræn-dækning, komposition |
| `docs/RACE_ENGINE_RULES.md` | Motoren, ruter og taktik: de to frosne kontrakter, rolle-vokabularet, mekanik-kataloget M1-M14, invarianterne, faserne F0-F6 |
| `docs/RACE_ENGINE_PLAN.md` | **SSOT for alt planlagt til motor og taktik**: beslutningslog, taktik-pakken, backlog med kilder, tests og spejling mod virkeligheden. Læs FØR motor- eller taktikarbejde |
| `docs/PLANNING_CENTER_RULES.md` | Holdudtagelse og sæsonplanlægning: IA'en Z1-Z4, skrivevejen og dens rate limit, linserne, assistent-gaten |
| `docs/ECONOMY_RULES.md` | Økonomi, værdi og løn |
| `docs/PROGRESSION_RULES.md` | Rytterudvikling, træning, potentiale, lofter, rating, ryttertyper |
| `docs/ASSISTANT_RULES.md` | **SSOT for assistenten:** auto-udtagelse, sen redning ved afvikling, peak-forslag, automatisk træningsfokus · hvad den ikke må bryde · kendte afvigelser (#3957, #3743) |
| `docs/TRAINING_RULES.md` | **SSOT for træningsmaskinen:** det daglige tick, dagstyper, ugerytme, restitution, træner- og facilitets-effekt, løbsdages forhold til træning. Lofter og rating bor i PROGRESSION_RULES |
| `docs/YOUTH_RULES.md` | **SSOT for ungdommen:** akademiet som paraply, Junior team (16-18) og U23 team (19-22) med aldersloft, frit flyt, én kontraktmodel, egne ungdomskalendere og pyramider, Graduation Day, "kommer snart"-reglen. Skabelse bor i RIDER_GENERATION, udvikling i PROGRESSION/TRAINING |
| `docs/TRANSFER_MARKET_RULES.md` | **SSOT for transfermarkedet:** auktionens livscyklus og timere, bud og autobud, frie agenter, annullering, finalisering, lån, udskudte holdskifter, trup-lofter, misbrugs-gates |
| `docs/SOCIAL_RULES.md` | **SSOT for de sociale features:** Discord-kobling og rollesync, DM-udsendelse og præferencer, notifikationer, achievements, holdprofiler, ranglister. Forummets indhold bor i FORUM_RULES |
| `docs/SURVEY_SYSTEM.md` | **SSOT for in-app spørgeskemaer (#4943):** tabeller og livscyklus (draft/open/closed), værdi-former i `survey_responses.value`, join-nøglerne til segmentering (division, sæsoner, Pro, hyppighed, sprog) og fem færdige analyse-forespørgsler |
| **SSOT'er · Forretning (#5048)** | |
| `docs/BILLING_STACK.md` | **SSOT for betaling:** Alunta, Stripe og Dinero, priser og produkt-tiers. Læs FØR du rører noget der tager penge |
| `docs/GROWTH_STACK.md` | **SSOT for vækst:** mandagstallene og deres procedure, kanaler og UTM-konvention, kampagner, interviews. Læs FØR du citerer et forretningstal eller starter en kanal |
| `docs/ANALYTICS_STACK.md` | **SSOT for måling:** ét ansvar pr. værktøj, samtykke pr. vendor, event-katalog, definitioner ("aktiv", D7). Læs FØR du bygger et event eller læser et dashboard |
| `docs/EMAIL_STACK.md` | **SSOT for mail:** typer, gate-kæde, samtykke-hjemmel pr. type, drift-tærskler, kendte huller. Læs FØR du rører noget der sender mail |
| `docs/COMMS_PLAYBOOK.md` | **SSOT for spillerkommunikation:** kadence, kanaler, skabeloner, opslags-bank. Læs FØR du skriver noget der skal ud til spillerne. Stemmen bor i `TONE_OF_VOICE.md`, teknikken i `SOCIAL_RULES.md` |
| `docs/PATCH_NOTES_RULES.md` | **SSOT for patch notes-produktion (site + Discord, #4521):** `patch-notes/released/` (én fil pr. udgave) som eneste kilde, Discord som ordret udsnit, hvem poster, åben kadence-diskussion. Format-detaljerne bor stadig i `TONE_OF_VOICE.md` |
| `docs/GAME_INVARIANTS.md` | Game-balance konstanter (sponsor/balance/gældsloft/upload-grænser) |
| `docs/RIDER_GENERATION.md` | SSOT for hvordan ryttere SKABES: determinisme, navne-pools, trupstørrelser, AI-fyld-politik, derive-kæden. Skal opdateres ved enhver ændring i generationen (#4178) |
| `docs/ALUNTA_OPS.md` | Alunta webhook/reconcile-opsætning · Infisical-nøgler · hvilke dashboard-events skal slås til · pre-fornyelses-tjekliste (#2736) |
| `docs/BUSINESS_STRATEGY.md` | Monetization-spørgsmål · tier-struktur · validation sprint · UCI/IP-risiko · dansk finansiering · fact-check krav |
| `docs/AGENT_PLAYBOOK.md` | Hvornår Fable/Opus/Sonnet, hvornår én agent vs bølge · verifikations-trappen (bevisbyrde pr. påstandstype) · faste faldgruber (gennemsnit/median, vindue/tilstand, id/kategori, sæson/sæson, klasse/fil) · fleet-prompt-regler · orkestratorens pligter · hvad det koster |
| `docs/AGENT_ARCHITECTURE.md` | Cross-agent bug · parallel-session-setup · failure-mode lookup (auto-gen fra learnings) |
| `docs/WORKTREE_WORKFLOW.md` | Setup af parallelle Claude Code-sessioner via git worktrees · `new-worktree.ps1` / `remove-worktree.ps1` · node_modules-sharing · memory-junction · branch-collision gotchas |
| `docs/PARALLEL_WORKTREE_ORCHESTRATION.md` | 7-step protokol + **fire spoergsmaal foer spawn** (verifikationsniveau: kun een FULL e2e ad gangen · filkonflikt-kort · kadence + ret til wip-commits · `worker-status.ps1`) for parallel worktree-orchestration (3+ subagents, ~30 min wall-clock vs. 2-3h sekventielt) · candidate-selection · sub-agent prompt template · token-budget · pitfalls |
| `docs/AI_CHANNEL_ROUTING.md` | Tvivl om kanal-valg (Claude Code vs chat vs Cowork vs Dispatch) · use-case→kanal matrix · anti-patterns |
| `docs/AI_COUNCIL.md` | **RETIRED 2026-06-25** — gravsten. 3-AI-council (Claude/Codex/Manus) udfaset; solo Claude-operation, Claude ejer alle beslutninger. |
| `docs/DISPATCH_PLAYBOOK.md` | Før mobil→PC agentic dispatch (scheduled-tasks, Claude mobile app Dispatch, RemoteTrigger) · safe/forbidden tasks · pre-flight checklist · verification on return |
| `docs/AI_OPS_SCALING_ROADMAP.md` | Konsolideret AI/Ops + skalerings-roadmap (Track A token-reduktion + cross-PC vs Track B Epic #323) · overlap-mapping · anbefalet eksekvering |
| `docs/AI_OPS_REFERENCE.md` | WARM-tier udfasning af `AGENTS.md` (split [#733](https://github.com/NicolaiDolmer/CyclingZone/issues/733)) · cross-PC setup-detaljer · session-rytme-signaler + close-out-tjeklister · token-effektiv kontekst-tabel · PR-preflight + verifikations-tiers · dependency-sync efter `git pull` · loops quick-ref A-I (rolle-fordeling/AI-ejerskab udfaset 2026-06-25 — solo Claude) |
| `docs/OWNER_ALERT_ROUTING.md` | Ejer-alarm-routing (#9031): hvad der pinger ejeren på Discord (kun når spillerne rammes), digest-issue #9056, sessionsstart-hook, kortlægning før/efter |
| `docs/AI_OPS_DISABLE_PLAYBOOK.md` | MCP/skills audit + disable-handlinger |
| `docs/AI_OPS_QUALITY_CANARIES.md` | Regression-tjek efter token-reduktion |
| `docs/AI_OPS_TOKEN_BUDGET.md` | Token-budget regler + tier-system |
| `docs/AI_OPS_BLIND_SPOTS.md` | Ops blind spots og fail-modes |
| `docs/AI_OPS_COST_MODEL.md` | Cost-baseline ved 5k/10k brugere |
| `scripts/agent-doctor.ps1` (`install-parity` check) | Lockfile vs `node_modules` drift på direct deps. Fanger #616-mønstret (`npm install` lyver "up to date"). Fix: `npm run sync-deps`. Snapshots i `docs/metrics/install-snapshot-*.json` |
| `docs/RUNBOOK_RESTORE_DRILL.md` | Supabase backup restore-drill cadence, procedure og smoke-tests |
| `docs/runbooks/youth-season-groups.md` | Læg ungdomsgrupperne om til en ny sæson: prøvekørsel, ejerens ja, genoptag og fortryd (#8931) |
| `docs/runbooks/GSC_SERVICE_ACCOUNT.md` | Ejer-guide: Google service-konto der giver `scripts/gsc-report.mjs` læseadgang til Search Console (#3797) |
| `docs/SEASON_TRANSITION_CHECKLIST.md` | Admin-checklist for sæson N→N+1 (sæt closes_at, cron-chain-tider, verifikation, abort-procedure) |
| `docs/slices/<slug>.md` | Slice har dedikeret brief |
| `docs/prompts/<type>.md` | Session-prompt templates: `bugfix.md` · `investigation.md` · `postmortem.md` · `mobile-to-code.md` · `ultrareview-economy.md` (B7/B8, [#561](https://github.com/NicolaiDolmer/CyclingZone/issues/561)/[#562](https://github.com/NicolaiDolmer/CyclingZone/issues/562)) |
| `docs/agents/CODEX_PROMPTS.md` | Codex-prompter: engangs-verifikation per PC · daglig session-start · design-kontrakt før UI-arbejde ([#5065](https://github.com/NicolaiDolmer/CyclingZone/issues/5065)) |
| `docs/agents/CROSS_PC_PROMPT.md` | Cross-PC session-start-prompt (paste ved PC-skift) |
| `gh issue view N --comments` | Behov for sessionshistorik på issue |
