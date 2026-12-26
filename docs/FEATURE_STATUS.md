# FEATURE STATUS

> **GENERERET FIL - rediger den ALDRIG i haanden.**
> Kilde: [`docs/FEATURE_REGISTRY.yml`](FEATURE_REGISTRY.yml). Regenerér: `node scripts/generate-feature-status.mjs`.
> Flag-gate mod prod: `node scripts/check-feature-registry-flags.mjs`

Tilstand afledes af kode og prod-flag, aldrig af prosa. Epic = issue. Flag = noegle i prod `app_config`.
Live: navn + dato (#5430). Arkiv: live verificeret over 7 dage foer registrets nyeste dato, og retired; kun id (#5319).

## race-engine

**arkiv:** `form-and-fatigue` · `luxury-helper-role` · `race-all-out-7280` · `race-day-form-6649` · `race-day-words-7725` · `race-descent-task-7380` · `race-engine-profile-hills` · `race-engine-s5-profiles` · `race-engine-v3` · `race-engine-v3-scoring` · `race-engine-v4` · `race-final-km-boundary-7383` · `race-finalize-resumable` · `race-form-peaks` · `race-hilly-selection-8799` · `race-intention-choice` · `race-itt-no-day-roll-7726` · `race-itt-save-7332` · `race-itt-terrain-6595` · `race-jersey-hunt-7855` · `race-notify-outbox` · `race-peak-leadup-all-rows-8180` · `race-team-chase-7730` · `race-team-class-per-stage-9357` · `team-selection-and-roles` · `race-official-times-v1`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Long descent chase cap (`race-descent-regroup-cap-7644`)|dormant|`descent_regroup_cap_7644`|[doc](RACE_ENGINE_RULES.md)|#7644|2026-11-04|Slukket; tændes af ejeren.|
|One team holds a harmless mountain breakaway (`race-breakaway-hold-6912`)|building|`breakaway_hold_6912`|[doc](RACE_ENGINE_RULES.md)|#6912|2026-12-23|Slukket.|
|The captain sprints when the stage suits him (`race-captain-bunch-sprint-9895`)|building|`captain_bunch_sprint_9895`|[doc](RACE_ENGINE_RULES.md)|#9895|2026-12-26|Slukket.|
|If the captain is dropped (`race-if-captain-dropped-5574`)|building|`helper_if_captain_dropped_5574`|[doc](RACE_ENGINE_RULES.md)|#5574|2026-12-26|Slukket.|
|Attack on a chosen climb (`race-long-attack-7884`)|building|-|[doc](RACE_ENGINE_RULES.md)|#7884|2026-11-26|Nøgle long_attack_7884 (off).|
|Atomic stage write and resume checkpoint (`race-stage-atomic-resume`)|building|-|[doc](GAME_INVARIANTS.md)|#9615|2026-12-21|race_stage_atomic_resume_9615 (off). Kræver ejer-ja.|
|Own claim for every attempt at a stage (`race-stage-claim-lease`)|building|-|[doc](GAME_INVARIANTS.md)|#9684|2026-12-24|Miljøvariabel CZ_STAGE_CLAIM_9684, off. Kræver migrationen og ejer-ja.|
|Tired riders can miss the time limit, with a warning (`race-time-limit-fatigue-7715`)|building|-|[doc](RACE_ENGINE_RULES.md)|#7715|2026-11-07|Nøgle time_limit_fatigue_7715 (off).|

## race-day

**arkiv:** `auto-entry-generator` · `race-day-development` · `race-day-engine` · `race-detail-page` · `race-page-tabs-v2` · `race-page-v6` · `race-replay` · `rider-why-button` · `role-scope-choice` · `spoiler-shield` · `stage-page-v2` · `stage-plan-v1` · `stage-scheduler` · `tactics-ready` · `race-breakaway-outlook`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|New Race Centre with your live race first (`race-centre-v2`)|building|-|-|#9723|2026-12-22|race_centre_v2_9723 (off).|
|Attacks in the race film (`race-film-attack-story-8045`)|building|-|[doc](superpowers/specs/2026-11-12-8045-angrebsforloeb-design.md)|#8045|2026-12-23|-|
|Race film on group time (`race-film-own-time-6350`)|building|-|[doc](superpowers/specs/2026-12-23-6350-gruppens-eget-tidspunkt-design.md)|#6350|2026-12-23|-|
|Timed task changes (`tactics-choose-when-7417`)|building|-|[doc](RACE_ENGINE_RULES.md)|#7417|2026-12-24|-|

## market

**arkiv:** `auctions` · `direct-transfers` · `market-auto-accept` · `market-commitment` · `release-defer-stage-race` · `rider-swaps` · `rider-valuation-v5` · `sale-escrow` · `market-value-blend` · `rider-loans`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|A won auction always goes through (`auction-no-fall`)|building|-|[doc](superpowers/specs/2026-12-20-9390-auktion-kan-ikke-falde-design.md)|#9390|2026-12-20|auction_no_fall_9390 (off). Krav: #9607.|
|Auctions across season change (`auctions-across-season-change`)|building|`auctions_cross_season_8875`|[doc](TRANSFER_MARKET_RULES.md)|#8875|2026-12-22|Slukket.|
|AI and unsolicited bids (`ai-unsolicited-bids`)|idea|-|[doc](TRANSFER_MARKET_RULES.md)|#1310|2026-09-06|Findes ikke i kode.|

## squad

**live:** Keyboard shortcuts (`keyboard-shortcuts-6915`) 2026-12-23

**arkiv:** `champion-jerseys` · `contracts` · `rider-compare-and-watchlist` · `rider-hover-card` · `rider-rating-best-role-display` · `sentence-case-labels` · `squad-management` · `talent-marks` · `youth-squad-pages`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Empty pages with real content (`empty-states-9447`)|beta|`empty_states_9447`|-|#9447|2026-12-25|Beta fra 25/12 (ejer-ja). Ønskeliste, Transfers og rytterdatabasen.|
|Shared table (`table-foundation-9329`)|beta|`table_rider_database_9329`|-|#9329|2026-12-25|Holdprofilen er tændt for alle 25/12 (ejer-ja); syv tabeller er i beta, Rytterranglisten er slukket. Kontakter table_<id>_9329 (tableRegistry.js).|
|Page titles that match the menu (`titles-tabcounts-9447`)|beta|`titles_tabcounts_9447`|-|#9447|2026-12-25|Beta fra 25/12 (ejer-ja). Kun titler; fanetal, Dashboard, Mit Hold, U23 og Junior som i dag (ejer 25/12).|
|Phone navigation (`phone-navigation-9465`)|dormant|`phone_nav_9465`|[doc](design/TASTE.md)|#9465|2026-12-22|Trin 1. Slukket; ejeren tænder den: først admin (kun ham), så beta, så on.|
|Teamwork and Leadership abilities (`mental-abilities-teamwork-leadership`)|building|-|[doc](superpowers/specs/2026-09-15-holdarbejde-og-lederskab-evner-design.md)|#1177|2026-11-04|Kun data. Mangler #5348 og #5349.|
|New riders' primary type (`rider-primary-type-from-distribution`)|building|-|[doc](RIDER_GENERATION.md)|#8696|2026-11-25|Eksisterende ryttere ændres ikke.|
|Rider database on the shared TanStack table (`tanstack-table-9074`)|building|`tanstack_table_9074`|-|#9074|2026-12-05|Off. Kun computer.|
|Join the youth races (`youth-join`)|building|`youth_join`|[doc](YOUTH_RULES.md)|#8931|2026-12-23|Slukket. Siden er bygget; ejeren ser den før tænding.|

## training

**arkiv:** `ability-cap-per-date` · `ai-team-frozen-state-8614` · `condition-model-v2` · `condition-v2-race-date-training-day` · `daily-training` · `development-curve-b` · `development-xp-model` · `peak-planner` · `potential-estimate-display` · `potential-estimate-writes` · `potential-single-number` · `prognosis-trend-8604` · `race-day-role-yield` · `season-fatigue-reset` · `settle-race-session-after-stage` · `train-now-bonus` · `train-now-instant` · `train-now-whole-day` · `training-bulk-day` · `training-catalog-v3` · `training-condition-per-date` · `training-daily-receipt` · `training-day-override-8592` · `training-decision-card` · `training-effort-levels-7947` · `training-fatigue-now-7801` · `training-fatigue-rules` · `training-groups` · `training-hard-sessions-cobbles-echelon-attack` · `training-mobile-table` · `training-no-division-human-no-tick-6110` · `training-page-r5` · `training-program-cells` · `training-programs` · `training-rotation-8548` · `training-score` · `training-tick-per-race-day` · `training-tick-system` · `training-train-now` · `training-w1-v2-7947` · `training-week-forecast-8580` · `training-week-priority-8549`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Development Score B in the engine (`development-score-b-engine`)|dormant|`development_score_v2`|[doc](TRAINING_RULES.md)|#6110|2026-11-13|Parkeret. Aldrig samtidig med XP (#7584).|
|Catch-up via racing (`race-day-catchup`)|dormant|`race_day_catchup_enabled`|[doc](TRAINING_RULES.md)|#6950|2026-10-25|Ejer, med Udvikling 2.0.|
|Race day role base day (`race-day-role-base-day`)|dormant|`race_day_role_base_day_enabled`|[doc](TRAINING_RULES.md)|#6110|2026-11-03|Under race-day-role-yield.|
|Gradual aging (`gradual-aging`)|building|-|[doc](TRAINING_RULES.md)|#8531|2026-12-22|Nøgle gradual_aging_8531, off. Tændes før skiftet 26/12 kl. 17 efter ejer-ja, ellers sker aldringen på én gang som før.|
|Rider history is kept (`rider-history`)|building|-|[doc](TRAINING_RULES.md)|#2490|2026-12-23|Nøgle rider_history_2490, off. Tidligst 28/12, efter ejer-ja.|
|Injuries heal over the off-season (`season-injury-reset`)|building|`season_injury_reset_mode`|[doc](TRAINING_RULES.md)|#5865|2026-11-25|clear i prod siden 25/11.|
|One race day, one use (`training-race-slot-guard`)|building|-|[doc](TRAINING_RULES.md)|#9248|2026-12-17|training_race_slot_guard_9248 (off), #9472.|

## academy

**live:** A bought rider keeps your knowledge, own riders cannot be scouted (`bought-rider-knowledge-8024`) 2026-12-19

**arkiv:** `academy` · `academy-intake-pull` · `academy-page-v2-8081` · `academy-pull-reminder` · `academy-sunday-drip` · `intake-offer-expiry` · `scout-per-staff-capacity` · `scout-queue` · `scout-system` · `scouting-v2` · `promotion-pending`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|AI academy pull (`academy-ai-weekly-pull`)|dormant|-|[doc](YOUTH_RULES.md)|#6666|2026-10-25|Flag academy_ai_weekly_pull_enabled; ikke nu.|
|Season academy intake (`season-academy-intake`)|dormant|`season_academy_intake_enabled`|[doc](YOUTH_RULES.md)|#2911|2026-10-15|Sikkerhedsventil; off.|
|Automatic youth squad promotion (`season-squad-promotion`)|building|-|[doc](YOUTH_RULES.md)|#7323|2026-11-24|Afventer prøveskiftet (#7325).|
|Three squads (`three-squads`)|spec|-|[doc](YOUTH_RULES.md)|#2492|2026-09-06|Slice 0 er leveret.|

## season

**live:** Season change page (`season-change-page`) 2026-12-25

**arkiv:** `ai-pool-retirement-v2` · `ai-team-retire` · `development-v2-aging` · `planning-workbench` · `season-end-recap` · `season-matrix-mobile` · `season-signup` · `season-transition` · `season-transition-reminder`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|New planning page as default (`planning-v2-default-8419`)|beta|-|[doc](PLANNING_CENTER_RULES.md)|#8419|2026-12-24|Beta, kontakt planning_v2_default_8419 (ejer-ja 23/12), set i spillet på ejerens hold 24/12.|
|Auto-generated season calendar (`auto-calendar`)|building|-|[doc](CALENDAR_RULES.md)|#5841|2026-11-25|Automatisk fra S7.|
|Automatic season transition cron (`season-auto-transition`)|building|-|[doc](CALENDAR_RULES.md)|#9302|2026-12-09|Fra S7. Kræver ejer-go.|
|Season documentary (LLM) (`season-documentary-llm`)|building|`season_documentary_llm_enabled`|-|-|2026-09-06|-|

## economy

**arkiv:** `auto-prize` · `economy-no-upkeep` · `finance-overview` · `rider-values-bulk-write` · `sponsors` · `upkeep-per-race-day`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Youth squad upkeep switch at season change (`academy-drift-kill-switch`)|dormant|`academy_drift_enabled`|[doc](SEASON_CUTOVER_RUNBOOK.md)|#5741|2026-10-26|Hjælp må ikke love drift.|

## club

**arkiv:** `facilities` · `staff`

## board

**live:** Board team profile from abilities (`board-profile-abilities`) 2026-12-23

**arkiv:** `board-mandate-model`

|Feature|State|Flag|SSOT|Epic|Verified|Note|
|-|-|-|-|-|-|-|
|Firing and season review (`board-firing-and-review`)|idea|-|[doc](BOARD_RULES.md)|-|2026-09-06|Findes ikke i kode.|

## social

**arkiv:** `forum` · `forum-pulse` · `notifications` · `player-ideas-6923`

## stats

**arkiv:** `profiles` · `race-library-v2` · `ranking-shadow-decoupled` · `results-archive` · `standings-and-rankings` · `hall-of-fame`

## onboarding

**arkiv:** `first-race-card` · `onboarding-first-session` · `season-start-guide` · `smart-signup-placement`

## comms

**live:** Alike messages become one in the inbox (`calm-inbox`) 2026-12-23

**arkiv:** `discord-welcome-inbox` · `email-loop` · `in-app-survey` · `manager-dm-v1` · `patch-notes-v2` · `push-notifications` · `roadmap-hub`

## billing

**arkiv:** `alunta-reconcile` · `cz-pro`

## ops

**arkiv:** `discord-player-dm-switch` · `ranking-shadow` · `rider-reputation` · `survey-banner`
