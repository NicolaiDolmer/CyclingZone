# FEATURE STATUS

> **GENERERET FIL - rediger den ALDRIG i haanden.**
> Kilde: [`docs/FEATURE_REGISTRY.yml`](FEATURE_REGISTRY.yml)
> Regenerér: `node scripts/generate-feature-status.mjs`
> Flag-gate mod prod: `node scripts/check-feature-registry-flags.mjs`

180 poster: live 148 · dormant 7 · building 15 · spec 1 · idea 2 · retired 7. Tilstand afledes af kode og prod-flag, aldrig af prosa.

Epic-numre er issues i NicolaiDolmer/CyclingZone. Flag er noegler i prod `app_config`.
Live vises samlet (navn + dato) pr. omraade; fulde raekker (flag/SSOT/epic/note) er kun for ikke-live (#5430).
Arkiv = live verificeret over 14 dage foer registrets nyeste dato: kun id (#5319).

## race-engine

**arkiv:** `form-and-fatigue` · `luxury-helper-role` · `race-all-out-7280` · `race-day-form-6649` · `race-day-words-7725` · `race-descent-task-7380` · `race-engine-profile-hills` · `race-engine-s5-profiles` · `race-engine-v3` · `race-engine-v3-scoring` · `race-engine-v4` · `race-final-km-boundary-7383` · `race-finalize-resumable` · `race-form-peaks` · `race-hilly-selection-8799` · `race-intention-choice` · `race-itt-no-day-roll-7726` · `race-itt-save-7332` · `race-itt-terrain-6595` · `race-jersey-hunt-7855` · `race-notify-outbox` · `race-peak-leadup-all-rows-8180` · `race-team-chase-7730` · `team-selection-and-roles`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Long descent chase cap (`race-descent-regroup-cap-7644`)|dormant|`descent_regroup_cap_7644`|[RACE_ENGINE_RULES](RACE_ENGINE_RULES.md)|#7644|2026-11-04|Slukket; tændes af ejeren.|
|Attack on a climb of your choice (`race-long-attack-7884`)|building|-|[7884-langt-angreb-design](superpowers/specs/2026-11-12-7884-langt-angreb-design.md)|#7884|2026-11-26|Nøgle long_attack_7884 uden række (off). Motoren tilsluttet bag startstempel og 'Angrib på'-vælgeren bygget (#8828); jagten (trin 5) og kalibreringen mangler før tænding.|
|Team classification from the three best times on each stage (`race-team-class-per-stage-9357`)|building|-|[RACE_ENGINE_RULES](RACE_ENGINE_RULES.md)|#9357|2026-12-16|Nøgle team_class_per_stage_9357 fødes som off af migrationen (2026-12-16-9357), der også tilføjer stempelkolonnen på races; før migrationen findes rækken ikke, og koden læser det som slukket. Reglen er bygget bag startstempel (kun etapeløb der starter efter tænding); migration og tænding er ejerens, omregning af kørte løb er et særskilt skridt.|
|Tired riders can miss the time limit, with a warning (`race-time-limit-fatigue-7715`)|building|-|[RACE_ENGINE_RULES](RACE_ENGINE_RULES.md)|#7715|2026-11-07|Nøgle time_limit_fatigue_7715 uden række (off).|
|Official time persistence revision (`race-official-times-v1`)|retired|-|[RACE_ENGINE_RULES](RACE_ENGINE_RULES.md)|#6284|2026-10-16|Frosset prototype.|

## race-day

**arkiv:** `auto-entry-generator` · `race-day-development` · `race-day-engine` · `race-detail-page` · `race-page-tabs-v2` · `race-page-v6` · `race-replay` · `rider-why-button` · `role-scope-choice` · `spoiler-shield` · `stage-page-v2` · `stage-plan-v1` · `stage-scheduler` · `tactics-ready`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Race film tells the attack as it happens (`race-film-attack-story-8045`)|building|-|[8045-angrebsforloeb-design](superpowers/specs/2026-11-12-8045-angrebsforloeb-design.md)|#8045|2026-11-26|Kun visning.|
|Engine breakaway forecast (`race-breakaway-outlook`)|retired|-|[RACE_ENGINE_RULES](RACE_ENGINE_RULES.md)|#6912|2026-11-13|Fjernet 13/11 (ejer); kode i #7277/#7343.|

## market

**arkiv:** `auctions` · `direct-transfers` · `market-auto-accept` · `market-commitment` · `release-defer-stage-race` · `rider-swaps` · `rider-valuation-v5` · `sale-escrow`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|AI and unsolicited bids (`ai-unsolicited-bids`)|idea|-|[TRANSFER_MARKET_RULES](TRANSFER_MARKET_RULES.md)|#1310|2026-09-06|Findes ikke i kode.|
|Market value blend sweep (`market-value-blend`)|retired|-|[ECONOMY_RULES](ECONOMY_RULES.md)|#3448|2026-10-15|Afløst af v6 (#4449).|
|Rider loans (`rider-loans`)|retired|-|[TRANSFER_MARKET_RULES](TRANSFER_MARKET_RULES.md)|#1994|2026-09-06|Afviklet; kun lån findes.|

## squad

**live:** Sentence case labels (`sentence-case-labels`) 2026-12-04

**arkiv:** `champion-jerseys` · `contracts` · `rider-compare-and-watchlist` · `rider-hover-card` · `rider-rating-best-role-display` · `squad-management` · `talent-marks` · `youth-squad-pages`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Teamwork and Leadership abilities (`mental-abilities-teamwork-leadership`)|building|-|[holdarbejde-og-lederskab-evner-design](superpowers/specs/2026-09-15-holdarbejde-og-lederskab-evner-design.md)|#1177|2026-11-04|Kun data bygget (#5268); motor (#5348), mentorpar (#5349) mangler.|
|New riders' primary type (`rider-primary-type-from-distribution`)|building|-|[RIDER_GENERATION](RIDER_GENERATION.md)|#8696|2026-11-25|Ejer 25/11: #5327 indgår i #8696 om rytterfødsel fra spillets egne priors. Eksisterende ryttere ændres ikke.|
|Shared table (`table-foundation-9329`)|building|`table_rider_database_9329`|-|#9329|2026-12-17|Ni kontakter, table_<id>_9329 (tableRegistry.js)|
|Rider database on the shared TanStack table (`tanstack-table-9074`)|building|`tanstack_table_9074`|-|#9074|2026-12-05|Kontakt tanstack_table_9074 (off, beta, on), seedes off af database/2026-12-05-9074-tanstack-table-flag.sql efter merge. Fase 1: rytterdatabasen og Trup (holdsiden) på computer; telefonen beholder D-047-tabellen. Ejeren flipper.|

## training

**live:** Program tab week plan and Groups tab (W1 v2) (`training-w1-v2-7947`) 2026-12-03

**arkiv:** `ability-cap-per-date` · `ai-team-frozen-state-8614` · `condition-model-v2` · `condition-v2-race-date-training-day` · `daily-training` · `development-curve-b` · `development-xp-model` · `peak-planner` · `potential-estimate-display` · `potential-estimate-writes` · `potential-single-number` · `prognosis-trend-8604` · `race-day-role-yield` · `season-fatigue-reset` · `settle-race-session-after-stage` · `train-now-bonus` · `train-now-instant` · `train-now-whole-day` · `training-bulk-day` · `training-catalog-v3` · `training-condition-per-date` · `training-daily-receipt` · `training-day-override-8592` · `training-decision-card` · `training-effort-levels-7947` · `training-fatigue-now-7801` · `training-fatigue-rules` · `training-groups` · `training-hard-sessions-cobbles-echelon-attack` · `training-mobile-table` · `training-no-division-human-no-tick-6110` · `training-page-r5` · `training-program-cells` · `training-programs` · `training-rotation-8548` · `training-score` · `training-tick-per-race-day` · `training-tick-system` · `training-train-now` · `training-week-forecast-8580` · `training-week-priority-8549`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Development Score B in the engine (`development-score-b-engine`)|dormant|`development_score_v2`|[TRAINING_RULES](TRAINING_RULES.md)|#6110|2026-11-13|Parkeret (ejer 31/10) til Udvikling 2.0. Aldrig samtidig med XP. Før tænding: #7584.|
|Catch-up via racing (`race-day-catchup`)|dormant|`race_day_catchup_enabled`|[TRAINING_RULES](TRAINING_RULES.md)|#6950|2026-10-25|Ejer, med Udvikling 2.0.|
|Race day role base day (`race-day-role-base-day`)|dormant|`race_day_role_base_day_enabled`|[TRAINING_RULES](TRAINING_RULES.md)|#6110|2026-11-03|#5950 løsning A (ejer 3/11), underkontakt til race-day-role-yield. Off.|
|Injuries heal over the off-season (`season-injury-reset`)|building|`season_injury_reset_mode`|[TRAINING_RULES](TRAINING_RULES.md)|#5865|2026-11-25|Prod 25/11: season_injury_reset_mode = clear. Selve nulstillingen efterprøves ved S5→S6.|

## academy

**live:** Academy page with tabs and age focus (`academy-page-v2-8081`) 2026-12-07 · Capacity per scout (`scout-per-staff-capacity`) 2026-12-05 · Scout queue (`scout-queue`) 2026-12-08 · Scouting with tabs and one reports table (`scouting-v2`) 2026-12-08

**arkiv:** `academy` · `academy-intake-pull` · `academy-pull-reminder` · `academy-sunday-drip` · `intake-offer-expiry` · `scout-system`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|AI academy pull (`academy-ai-weekly-pull`)|dormant|-|[YOUTH_RULES](YOUTH_RULES.md)|#6666|2026-10-25|Flag academy_ai_weekly_pull_enabled; ikke nu.|
|Season academy intake (`season-academy-intake`)|dormant|`season_academy_intake_enabled`|[YOUTH_RULES](YOUTH_RULES.md)|#2911|2026-10-15|Sikkerhedsventil (#2911); off i prod, ejer flipper.|
|Automatic youth squad promotion (`season-squad-promotion`)|building|-|[YOUTH_RULES](YOUTH_RULES.md)|#7323|2026-11-24|Bygget til prøveskiftet #7325, afventer verifikation og release.|
|Three squads (`three-squads`)|spec|-|[YOUTH_RULES](YOUTH_RULES.md)|#2492|2026-09-06|Slice 0 er leveret; resten er spec.|
|Awaiting promotion instead of auto-sale (`promotion-pending`)|retired|-|[YOUTH_RULES](YOUTH_RULES.md)|#5833|2026-11-24|#7323 erstatter valget med automatisk oprykning ved sæsonskiftet.|

## season

**arkiv:** `ai-pool-retirement-v2` · `ai-team-retire` · `development-v2-aging` · `planning-workbench` · `season-end-recap` · `season-matrix-mobile` · `season-signup` · `season-transition`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Auto-generated season calendar (`auto-calendar`)|building|-|[CALENDAR_RULES](CALENDAR_RULES.md)|#5841|2026-11-25|Ejer 25/11: S6 materialiseres manuelt. Automatisk kalender fra S7. Kontakten har ingen række i prod 25/11 (= off).|
|New planning page as default (`planning-v2-default-8419`)|building|-|[PLANNING_CENTER_RULES](PLANNING_CENTER_RULES.md)|#8419|2026-11-26|Off; tændes efter ejerens billede-go.|
|Automatic season transition cron (`season-auto-transition`)|building|-|[CALENDAR_RULES](CALENDAR_RULES.md)|#9302|2026-12-09|#9304 genindfører cron fra S7 bag season_cutover_enabled. Slukket ved fravær, off, beta eller læsefejl. Aktivering kræver ejer-go.|
|Season documentary (LLM) (`season-documentary-llm`)|building|`season_documentary_llm_enabled`|-|-|2026-09-06|-|
|Reminder before the season change (`season-transition-reminder`)|building|-|[COMMS_PLAYBOOK](COMMS_PLAYBOOK.md)|#7250|2026-12-17|Nøgle season_transition_reminder_enabled, off; ejeren tænder.|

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
|Firing and season review (`board-firing-and-review`)|idea|-|[BOARD_RULES](BOARD_RULES.md)|-|2026-09-06|Findes ikke i kode.|

## social

**live:** Suggest your own roadmap ideas (`player-ideas-6923`) 2026-12-04

**arkiv:** `forum` · `forum-pulse` · `notifications`

## stats

**arkiv:** `profiles` · `race-library-v2` · `ranking-shadow-decoupled` · `results-archive` · `standings-and-rankings`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Hall of Fame (`hall-of-fame`)|retired|-|-|#2359|2026-09-06|Redirecter til /standings.|

## onboarding

**arkiv:** `first-race-card` · `onboarding-first-session` · `season-start-guide`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Smart signup league placement (`smart-signup-placement`)|building|-|[GAME_INVARIANTS](GAME_INVARIANTS.md)|#9307|2026-12-08|Kontakt smart_signup_placement_enabled mangler i prod. Ejer-go efter verifikation og staging.|

## comms

**arkiv:** `discord-welcome-inbox` · `email-loop` · `in-app-survey` · `manager-dm-v1` · `patch-notes-v2` · `push-notifications` · `roadmap-hub`

## billing

**arkiv:** `alunta-reconcile` · `cz-pro`

## ops

**arkiv:** `discord-player-dm-switch` · `ranking-shadow` · `rider-reputation`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Survey banner (`survey-banner`)|retired|-|-|#2467|2026-10-15|Slettet.|
