# FEATURE STATUS

> **GENERERET FIL - rediger den ALDRIG i haanden.**
> Kilde: [`docs/FEATURE_REGISTRY.yml`](FEATURE_REGISTRY.yml)
> Regenerér: `node scripts/generate-feature-status.mjs`
> Flag-gate mod prod: `node scripts/check-feature-registry-flags.mjs`

189 poster: live 152 · beta 1 · dormant 7 · building 19 · spec 1 · idea 2 · retired 7. Tilstand afledes af kode og prod-flag, aldrig af prosa.

Epic-numre er issues i NicolaiDolmer/CyclingZone. Flag er noegler i prod `app_config`.
Live vises samlet (navn + dato) pr. omraade; fulde raekker (flag/SSOT/epic/note) er kun for ikke-live (#5430).
Arkiv = live verificeret over 7 dage foer registrets nyeste dato, og retired: kun id (#5319).

## race-engine

**live:** Team classification from the three best times on each stage (`race-team-class-per-stage-9357`) 2026-12-18

**arkiv:** `form-and-fatigue` · `luxury-helper-role` · `race-all-out-7280` · `race-day-form-6649` · `race-day-words-7725` · `race-descent-task-7380` · `race-engine-profile-hills` · `race-engine-s5-profiles` · `race-engine-v3` · `race-engine-v3-scoring` · `race-engine-v4` · `race-final-km-boundary-7383` · `race-finalize-resumable` · `race-form-peaks` · `race-hilly-selection-8799` · `race-intention-choice` · `race-itt-no-day-roll-7726` · `race-itt-save-7332` · `race-itt-terrain-6595` · `race-jersey-hunt-7855` · `race-notify-outbox` · `race-peak-leadup-all-rows-8180` · `race-team-chase-7730` · `team-selection-and-roles` · `race-official-times-v1`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Long descent chase cap (`race-descent-regroup-cap-7644`)|dormant|`descent_regroup_cap_7644`|[RACE_ENGINE_RULES](RACE_ENGINE_RULES.md)|#7644|2026-11-04|Slukket; tændes af ejeren.|
|Attack on a climb of your choice (`race-long-attack-7884`)|building|-|[7884-langt-angreb-design](superpowers/specs/2026-11-12-7884-langt-angreb-design.md)|#7884|2026-11-26|Nøgle long_attack_7884 uden række (off). Motor og vælger bygget (#8828); jagten (trin 5) og kalibreringen mangler.|
|Atomic stage write and resume checkpoint (`race-stage-atomic-resume`)|building|-|[GAME_INVARIANTS](GAME_INVARIANTS.md)|#9615|2026-12-21|Lokal prøve. Migrationen opretter race_stage_atomic_resume_9615 slukket. Kræver genoptagelig afslutning og særskilt ejerbeslutning.|
|Tired riders can miss the time limit, with a warning (`race-time-limit-fatigue-7715`)|building|-|[RACE_ENGINE_RULES](RACE_ENGINE_RULES.md)|#7715|2026-11-07|Nøgle time_limit_fatigue_7715 uden række (off).|

## race-day

**arkiv:** `auto-entry-generator` · `race-day-development` · `race-day-engine` · `race-detail-page` · `race-page-tabs-v2` · `race-page-v6` · `race-replay` · `rider-why-button` · `role-scope-choice` · `spoiler-shield` · `stage-page-v2` · `stage-plan-v1` · `stage-scheduler` · `tactics-ready` · `race-breakaway-outlook`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Race film tells the attack as it happens (`race-film-attack-story-8045`)|building|-|[8045-angrebsforloeb-design](superpowers/specs/2026-11-12-8045-angrebsforloeb-design.md)|#8045|2026-11-26|Kun visning.|

## market

**arkiv:** `auctions` · `direct-transfers` · `market-auto-accept` · `market-commitment` · `release-defer-stage-race` · `rider-swaps` · `rider-valuation-v5` · `sale-escrow` · `market-value-blend` · `rider-loans`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|A won auction always goes through (`auction-no-fall`)|building|-|[9390-auktion-kan-ikke-falde-design](superpowers/specs/2026-12-20-9390-auktion-kan-ikke-falde-design.md)|#9390|2026-12-20|Kontakt auction_no_fall_9390 (raekken findes ikke = slukket). Foer taending: ventende udgifter synlige, M3 on, tvangssalg uden auktionsryttere (#9607).|
|Auctions run across the season change (`auctions-across-season-change`)|building|`auctions_cross_season_8875`|[TRANSFER_MARKET_RULES](TRANSFER_MARKET_RULES.md)|#8875|2026-12-22|Kontakt auctions_cross_season_8875 (raekken findes ikke = slukket). Foer taending: proeve paa kopi af drift, ejerens ja til tekster og taending.|
|AI and unsolicited bids (`ai-unsolicited-bids`)|idea|-|[TRANSFER_MARKET_RULES](TRANSFER_MARKET_RULES.md)|#1310|2026-09-06|Findes ikke i kode.|

## squad

**arkiv:** `champion-jerseys` · `contracts` · `rider-compare-and-watchlist` · `rider-hover-card` · `rider-rating-best-role-display` · `sentence-case-labels` · `squad-management` · `talent-marks` · `youth-squad-pages`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Keyboard shortcuts (`keyboard-shortcuts-6915`)|beta|`keyboard_shortcuts_6915`|-|#6915|2026-12-18|Beta 18/12 (ejer: beta først, PR #9594). Spørg ejeren om on omkring 25/12.|
|Teamwork and Leadership abilities (`mental-abilities-teamwork-leadership`)|building|-|[holdarbejde-og-lederskab-evner-design](superpowers/specs/2026-09-15-holdarbejde-og-lederskab-evner-design.md)|#1177|2026-11-04|Kun data bygget (#5268); motor (#5348), mentorpar (#5349) mangler.|
|New riders' primary type (`rider-primary-type-from-distribution`)|building|-|[RIDER_GENERATION](RIDER_GENERATION.md)|#8696|2026-11-25|Ejer 25/11: #5327 indgår i #8696 (fødsel fra egne priors). Eksisterende ryttere ændres ikke.|
|Shared table (`table-foundation-9329`)|building|`table_rider_database_9329`|-|#9329|2026-12-17|Ni kontakter, table_<id>_9329 (tableRegistry.js)|
|Rider database on the shared TanStack table (`tanstack-table-9074`)|building|`tanstack_table_9074`|-|#9074|2026-12-05|Seedes off efter merge. Fase 1: rytterdatabasen og Trup på computer; telefonen beholder D-047-tabellen. Ejeren flipper.|

## training

**arkiv:** `ability-cap-per-date` · `ai-team-frozen-state-8614` · `condition-model-v2` · `condition-v2-race-date-training-day` · `daily-training` · `development-curve-b` · `development-xp-model` · `peak-planner` · `potential-estimate-display` · `potential-estimate-writes` · `potential-single-number` · `prognosis-trend-8604` · `race-day-role-yield` · `season-fatigue-reset` · `settle-race-session-after-stage` · `train-now-bonus` · `train-now-instant` · `train-now-whole-day` · `training-bulk-day` · `training-catalog-v3` · `training-condition-per-date` · `training-daily-receipt` · `training-day-override-8592` · `training-decision-card` · `training-effort-levels-7947` · `training-fatigue-now-7801` · `training-fatigue-rules` · `training-groups` · `training-hard-sessions-cobbles-echelon-attack` · `training-mobile-table` · `training-no-division-human-no-tick-6110` · `training-page-r5` · `training-program-cells` · `training-programs` · `training-rotation-8548` · `training-score` · `training-tick-per-race-day` · `training-tick-system` · `training-train-now` · `training-w1-v2-7947` · `training-week-forecast-8580` · `training-week-priority-8549`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Development Score B in the engine (`development-score-b-engine`)|dormant|`development_score_v2`|[TRAINING_RULES](TRAINING_RULES.md)|#6110|2026-11-13|Parkeret (ejer 31/10) til Udvikling 2.0. Aldrig samtidig med XP. Før tænding: #7584.|
|Catch-up via racing (`race-day-catchup`)|dormant|`race_day_catchup_enabled`|[TRAINING_RULES](TRAINING_RULES.md)|#6950|2026-10-25|Ejer, med Udvikling 2.0.|
|Race day role base day (`race-day-role-base-day`)|dormant|`race_day_role_base_day_enabled`|[TRAINING_RULES](TRAINING_RULES.md)|#6110|2026-11-03|#5950 løsning A (ejer 3/11), underkontakt til race-day-role-yield. Off.|
|Gradual aging (`gradual-aging`)|building|-|[TRAINING_RULES](TRAINING_RULES.md)|#8531|2026-12-22|Nøgle gradual_aging_8531, seedet off. Skal tændes før sæsonskiftet 26/12 kl. 17 efter ejerens ja, ellers falder hele aldringen på én gang som før.|
|Injuries heal over the off-season (`season-injury-reset`)|building|`season_injury_reset_mode`|[TRAINING_RULES](TRAINING_RULES.md)|#5865|2026-11-25|Prod 25/11: season_injury_reset_mode = clear. Selve nulstillingen efterprøves ved S5→S6.|
|One race day, one use (`training-race-slot-guard`)|building|-|[TRAINING_RULES](TRAINING_RULES.md)|#9248|2026-12-17|Nøgle training_race_slot_guard_9248, seedet off. Tændes efter ejerens ja (#9472).|

## academy

**live:** A bought rider keeps your knowledge, own riders cannot be scouted (`bought-rider-knowledge-8024`) 2026-12-19

**arkiv:** `academy` · `academy-intake-pull` · `academy-page-v2-8081` · `academy-pull-reminder` · `academy-sunday-drip` · `intake-offer-expiry` · `scout-per-staff-capacity` · `scout-queue` · `scout-system` · `scouting-v2` · `promotion-pending`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|AI academy pull (`academy-ai-weekly-pull`)|dormant|-|[YOUTH_RULES](YOUTH_RULES.md)|#6666|2026-10-25|Flag academy_ai_weekly_pull_enabled; ikke nu.|
|Season academy intake (`season-academy-intake`)|dormant|`season_academy_intake_enabled`|[YOUTH_RULES](YOUTH_RULES.md)|#2911|2026-10-15|Sikkerhedsventil (#2911); off i prod, ejer flipper.|
|Automatic youth squad promotion (`season-squad-promotion`)|building|-|[YOUTH_RULES](YOUTH_RULES.md)|#7323|2026-11-24|Bygget til prøveskiftet #7325, afventer verifikation og release.|
|Three squads (`three-squads`)|spec|-|[YOUTH_RULES](YOUTH_RULES.md)|#2492|2026-09-06|Slice 0 er leveret; resten er spec.|

## season

**live:** Reminder before the season change (`season-transition-reminder`) 2026-12-18

**arkiv:** `ai-pool-retirement-v2` · `ai-team-retire` · `development-v2-aging` · `planning-workbench` · `season-end-recap` · `season-matrix-mobile` · `season-signup` · `season-transition`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Auto-generated season calendar (`auto-calendar`)|building|-|[CALENDAR_RULES](CALENDAR_RULES.md)|#5841|2026-11-25|Ejer 25/11: S6 manuelt, automatisk fra S7. Kontakten uden række i prod (off).|
|New planning page as default (`planning-v2-default-8419`)|building|-|[PLANNING_CENTER_RULES](PLANNING_CENTER_RULES.md)|#8419|2026-11-26|Off; tændes efter ejerens billede-go.|
|Automatic season transition cron (`season-auto-transition`)|building|-|[CALENDAR_RULES](CALENDAR_RULES.md)|#9302|2026-12-09|#9304: cron fra S7 bag season_cutover_enabled; kun on tænder. Kræver ejer-go.|
|Season documentary (LLM) (`season-documentary-llm`)|building|`season_documentary_llm_enabled`|-|-|2026-09-06|-|

## economy

**arkiv:** `auto-prize` · `economy-no-upkeep` · `finance-overview` · `rider-values-bulk-write` · `sponsors` · `upkeep-per-race-day`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Youth squad upkeep switch at season change (`academy-drift-kill-switch`)|dormant|`academy_drift_enabled`|[SEASON_CUTOVER_RUNBOOK](SEASON_CUTOVER_RUNBOOK.md)|#5741|2026-10-26|B 18/10 (#6775): slukket i S5. Hjælp må ikke love drift.|

## club

**arkiv:** `facilities` · `staff`

## board

**arkiv:** `board-mandate-model`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Board team profile from abilities (`board-profile-abilities`)|building|`board_profile_abilities_9545`|[BOARD_RULES](BOARD_RULES.md)|#9545|2026-12-18|Nøgle board_profile_abilities_9545, off; ejeren tænder efter før/efter på 10 hold, før sæsonskiftet 26/12.|
|Firing and season review (`board-firing-and-review`)|idea|-|[BOARD_RULES](BOARD_RULES.md)|-|2026-09-06|Findes ikke i kode.|

## social

**arkiv:** `forum` · `forum-pulse` · `notifications` · `player-ideas-6923`

## stats

**arkiv:** `profiles` · `race-library-v2` · `ranking-shadow-decoupled` · `results-archive` · `standings-and-rankings` · `hall-of-fame`

## onboarding

**live:** Smart signup league placement (`smart-signup-placement`) 2026-12-18

**arkiv:** `first-race-card` · `onboarding-first-session` · `season-start-guide`

## comms

**arkiv:** `discord-welcome-inbox` · `email-loop` · `in-app-survey` · `manager-dm-v1` · `patch-notes-v2` · `push-notifications` · `roadmap-hub`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Alike messages become one in the inbox (`calm-inbox`)|building|-|-|#9514|2026-12-17|season_digest_9514: on for alle 20/12 efter ejer-ja (#9520). calm_inbox_9514: on for alle 20/12 efter ejer-ja (#9519).|

## billing

**arkiv:** `alunta-reconcile` · `cz-pro`

## ops

**arkiv:** `discord-player-dm-switch` · `ranking-shadow` · `rider-reputation` · `survey-banner`
