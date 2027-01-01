// #5259 · Kanonisk liste over de app_config-noegler der er STADIE-flag, dvs.
// dem der evalueres med evaluateFlagStage(off | beta | on).
//
// ── HVORFOR EN LISTE OG IKKE "alt i app_config" ─────────────────────────────
// app_config er en blandet noegle/vaerdi-tabel: tre-stadie-flag, tal
// (market_value_weekly_cap), tidsstempler (season_transition_planned_at) og
// EGNE tre-tilstande med et andet ordforraad — email_loop_* er off|dry_run|on
// og rider_reputation_enabled er off|shadow|on. Et admin-panel der satte
// "beta" paa en af dem, ville skrive en vaerdi ingen kode forstaar, og
// fail-safe'en i de moduler ville laese den som "off". Derfor: kun de noegler
// der faktisk gaar gennem evaluateFlagStage staar her.
//
// ── HVORFOR DEN IKKE KAN DRIVE FRA KODEN ────────────────────────────────────
// stageFlagCatalog.test.js scanner backend-kilden for moenstret
// `evaluateFlagStage(await readFlagStage(<klient>, <noegle>))` og fejler hvis
// en scannet noegle mangler her. En ny stage-flag-modul kan altsaa ikke smutte
// ind uden ogsaa at blive styrbar fra admin-fladen (samme forward-guard-idé
// som notificationTypes.test.js, #3016).

import { TABLE_FLAG_KEYS, TABLE_STAGE_FLAGS } from "./tableRegistry.js";

export const FLAG_STAGES = Object.freeze(["off", "beta", "on"]);

// #9465 · Trinnet "admin" (ejer 24/12: først ejeren, så beta, så alle): kun konti med rollen admin.
// Kun disse nøgler forstår det, og kun GET /api/feature-flags evaluerer det; alle andre læser det som off.
export const ADMIN_STAGE = "admin";
export const ADMIN_STAGE_FLAG_KEYS = Object.freeze(["phone_nav_9465"]);

/** Står kontakten på trinnet "admin", og forstår nøglen det? */
export function isAdminStage(key, value) {
  return value === ADMIN_STAGE && ADMIN_STAGE_FLAG_KEYS.includes(key);
}

export function isValidFlagStage(stage, key) {
  return FLAG_STAGES.includes(stage) || isAdminStage(key, stage);
}

/**
 * Hver post: { key, area, label }.
 *  - `area` grupperer tavlen (samme vokabular som docs/FEATURE_REGISTRY.yml).
 *  - `label` er ADMIN-tekst (dansk) — fladen er ejerens, ikke spillerens, og
 *    oversaettes derfor ikke (samme valg som resten af /admin).
 */
export const STAGE_FLAGS = Object.freeze([
  { key: "ranking_shadow_decoupled_6765", area: "race-day", label: "Rangliste: uafhængigt skyggepas" },
  // #6765 PR 1: reservens vagt (kildevalg efter kvittering, varigt læsefejl-signal). Seedet off; ejer-only flip.
  { key: "ranking_reserve_guard_6765", area: "race-day", label: "Rangliste: reservens vagt" },
  // ── Spiller-vendte funktioner ─────────────────────────────────────────────
  { key: "academy_enabled", area: "academy", label: "Akademi" },
  { key: "academy_intake_pull_enabled", area: "academy", label: "Akademi — træk af nye talenter" },
  { key: "intake_offer_expiry_enabled", area: "academy", label: "Akademi — udløb på tilbud" },
  { key: "season_academy_intake_enabled", area: "academy", label: "Akademi — sæsonoptag" },
  { key: "board_mandate_model_enabled", area: "board", label: "Bestyrelse — mandat-modellen" },
  // #9545: holdprofil og U25-mål læser evnerne 1-99 (omregnet til den gamle skala) i stedet for stat_*. Seedet off;
  // kun "on" tænder ("beta" = slukket, cron uden viewer). Ejer-only flip, før sæsonskiftet 26/12.
  { key: "board_profile_abilities_9545", area: "board", label: "Bestyrelse — holdprofil fra evnerne" },
  // #7250: indbakke-påmindelsen 7 dage og 48 timer før sæsonskiftet. Seedet off; kun "on" tænder (cron uden viewer). Ejer-only flip.
  { key: "season_transition_reminder_enabled", area: "economy", label: "Påmindelse før sæsonskiftet (7 dage / 48 timer)" },
  // #9785: siden "Sæsonskiftet" og linjen til den på forsiden og i kalenderen. Kun visning, ingen regler. Ikke seedet = off. Ejer-only flip.
  { key: "season_change_page_9785", area: "season", label: "Siden Sæsonskiftet, med linjen på forsiden og i kalenderen" },
  // #8875: auktioner hen over sæsonskiftet, pause mens sæsonen gøres klar, intet nødlån ved skiftet. Kun "on" tænder
  // ("beta" = slukket). Databasen afviser den sammen med auction_no_fall_9390. Ejer-only flip, før skiftet starter.
  { key: "auctions_cross_season_8875", area: "market", label: "Auktioner hen over sæsonskiftet" },
  { key: "daily_training_enabled", area: "training", label: "Daglig træning" },
  // #7801: træthed lige nu på fladerne, i træningens regler og i assistentens udtagelse. Ikke seedet = off;
  // kun "on" tænder, "beta" læses som off (riderFatigueNowFlag.js). Ejer-only flip.
  { key: "fatigue_now_7801", area: "training", label: "Træthed lige nu — flader og regler" },
  // #6110 ejer 19/11: "hold uden division skal ikke træne". Seedet off; ejer-only flip.
  { key: "training_calendar_tick_ai_only", area: "training", label: "Kalenderdagens tick kun for AI-hold uden division" },
  // #8614 ejer 23/11 + 26/11 (valg B): AI-hold fast træthed og form, intet tick, ingen skader. Seedet off; ejer-only flip.
  { key: "ai_team_frozen_state_8614", area: "training", label: "AI-hold: fast træthed og form, intet tick, ingen skader" },
  // #7947: alle træninger på Let/Mellem/Hård. Seedet off; kun "on" tænder (trainingEffortLevels.js). Ejer-only flip.
  { key: "training_effort_levels", area: "training", label: "Alle træninger på Let/Mellem/Hård" },
  { key: "training_score_visible", area: "training", label: "Træningsscore 1-99 (visning)" },
  { key: "training_mobile_table", area: "training", label: "Træningssiden på mobil — ny tabel" },
  // #7947 ejer 20/11: træningssidens I dag-fane i R5-udgaven. Seedet off; kun "on" tænder. Ejer-only flip.
  // #7947 W1 v2 (ejer 26/11): Program-ugen + egen Grupper-fane. Seedet off; kun "on" tænder. Ejer-only flip.
  { key: "training_w1_v2", area: "training", label: "Træningssiden: Program W1 v2 (ugeplan, Grupper-fane)" },
  // #8548: rotation (pas 1..N der venter ved hvile og løb). Seedet off; ejer-only flip.
  { key: "training_rotation", area: "training", label: "Træning — rotation (pas der venter ved hvile og løb)" },
  // #8549 PR 2: Week blocks i motoren (prioritet pr. felt, ét låst pas pr. dag). Seedet off; ejer-only flip.
  { key: "training_week_priority", area: "training", label: "Træning — Week blocks: prioritet og låst pas" },
  // #8580 / #8550 del 3: den rullende uge (i dag + 7 dage) til dagsvælgeren. Seedet off; ejer-only flip.
  { key: "training_week_forecast", area: "training", label: "Træning — den rullende uge (dagsvælgeren)" },
  // #8592 / #8819: "Kun denne dag" (et pas på én dato). Seedet off; ejer-only flip.
  { key: "training_day_override_8592", area: "training", label: "Træning — Kun denne dag (et pas på én dato)" },
  // #1140: "Your first race"-kort for nye hold paa dashboardet. Seedet off.
  { key: "first_race_card", area: "onboarding", label: "Dit første løb — kort på dashboardet (nye hold)" },
  // #6523: ingen kode laeser den laengere; raekken bliver kun for patch-noten (se PLAYER_VISIBLE_FLAG_KEYS).
  { key: "training_bulk_day", area: "training", label: "Træning — sæt dagen for flere ryttere" },
  // #6110 S26: "Dagens beslutning"-kortet oeverst paa Today-fanen. Seedet off.
  { key: "training_decision_card", area: "training", label: "Træning — Dagens beslutning (kort øverst)" },
  { key: "training_tick_per_race_day", area: "training", label: "Træning pr. løbsdag" },
  { key: "training_condition_per_date", area: "training", label: "Træningstilstand pr. dato" },
  // #4847: "Train now" uden bonus. Kraever training_condition_per_date.
  { key: "training_train_now", area: "training", label: "Træn nu (uden bonus)" },
  // #7737: træning med det samme for ryttere med løb senere samme dag. "on" = alle, "beta" = kun beta-testere. Ejer-only flip.
  { key: "training_train_now_instant", area: "training", label: "Træn nu med det samme (løbsryttere)" },
  // #8531: aldringens fald fordeles over saesonens loebsdatoer. Seedet off; kun "on" taender. Ejer-only flip, foer saesonskiftet.
  { key: "gradual_aging_8531", area: "training", label: "Aldring falder gradvist gennem sæsonen (#8531, kun on)" },
  // #2490: potentiale, prognose og traeningsvalg gemmes med dato. Intet synligt. Seedet off; kun "on" taender. Ejer-only flip, efter saesonskiftet.
  { key: "rider_history_2490", area: "training", label: "Rytterens historie gemmes: potentiale, prognose og valg (#2490, kun on)" },
  // #9248: databasevaern + loebsdagsraekkefoelge. Seedet off; kun "on" taender, "beta" laeses som off. Ejer-only flip.
  { key: "training_race_slot_guard_9248", area: "training", label: "Én løbsdag, én brug: træning og løb i rækkefølge (#9248, kun on)" },
  { key: "training_settle_race_session", area: "training", label: "Løbets session afregnes efter etapen (#7982, kun on)" },
  { key: "training_train_now_bonus", area: "training", label: "Træn nu: separat træningsbonus" },
  // #4629: programmer pr. løbsdag, seedet i beta 26/9. Flip til on er ejer-only.
  { key: "training_programs", area: "training", label: "Træningsprogrammer pr. løbsdag" },
  // #5932: de 35 felter for alle hold (ejer 29/9). Kataloget bliver bag training_programs.
  { key: "training_program_cells", area: "training", label: "Træningsfelter pr. løbsdag (35 felter)" },
  // #4854/#5620: spillerens egne regler (træthedsgrænse), seedet i beta. Flip til on er ejer-only.
  { key: "training_fatigue_rules", area: "training", label: "Træthedsgrænse (spillerens regler)" },
  // #6000: træningsgrupper, seedet i beta. Kræver training_program_cells. Flip til on er ejer-only.
  { key: "training_groups", area: "training", label: "Træningsgrupper" },
  // #5319: træningskatalog v3 (5 nye hårde sessioner), seedet off. Flip er ejer-only.
  { key: "training_catalog_v3", area: "training", label: "Træningskatalog v3 (nye hårde sessioner)" },
  // #6490: træningshistorikken læser rytterne fra kvitteringerne. Seedet off; kun "on" tænder. Ejer-only flip.
  { key: "training_history_from_ticks_6490", area: "training", label: "Træningshistorik fra kvitteringerne" },
  // #6490 trin c: peak-signalet (motorens input) læser fra kvitteringerne. Egen kontakt, seedet off,
  // binær (kun "on" tænder). Ejer-only flip; se #8180 om rækkeloftet på den gamle læsning.
  { key: "training_peak_from_ticks_6490", area: "training", label: "Peak-signal fra kvitteringerne (motor)" },
  // #6490 B: aftenkørslen genbruger Træn nu-hukommelsen (samme resultat, færre DB-kald). Binær, seedet off.
  { key: "training_sweep_memory_6490", area: "training", label: "Aftentræningen: hent én gang pr. hold" },
  // #8143 H: én delt hukommelse for indstillinger på serveren (60 s). Binær, seedet off.
  { key: "config_cache_8143", area: "ops", label: "Indstillinger huskes delt på serveren" },
  { key: "peak_planner_enabled", area: "training", label: "Form-planlægger" },
  // #7536: motoren laeser kun "on" (beta = off); Hjaelp-blokken foelger samme svar.
  { key: "condition_v2_race_date_training_day", area: "training", label: "Træning på løbsdato vejer et helt døgn" },
  // #5435: pensioneret (#6853), koden læser den ikke. Rækken bliver kun for patch notes-mærket.
  { key: "rider_best_role_display", area: "squad", label: "Rating = bedste rolle nu (visning)" },
  // #5519: kun visning + ét laese-endpoint. Ejeren flipper efter visuelt go.
  { key: "youth_squad_pages", area: "squad", label: "U23 team- og Junior team-sider" },
  // #8931: "Deltag" i ungdomsløb: tilmelding, køen hvert 5. minut og nye holds ungdomsplads. Seedet off.
  { key: "youth_join", area: "squad", label: "Deltag i ungdomsløb" },
  // #7880: gemt startopstilling, faste og åbne pladser. Kun hent og gem på serveren endnu. Seedet off.
  { key: "saved_lineup_7880", area: "squad", label: "Gemt startopstilling" },
  // #7824: mestertrøjer ved rytternavne. Kun visning, seedet off.
  { key: "champion_jerseys_7824", area: "squad", label: "Mestertrøjer ved rytternavne (verden, U23, kontinent, national)" },
  { key: "facilities_enabled", area: "club", label: "Faciliteter" },
  // #5115: siden "Holdets udseende" og holdmaerker i lister. Ren visning. Seedet off; ejer-only flip.
  { key: "team_identity_5115", area: "club", label: "Holdets udseende: logo, trøje og land" },
  // Kill-switch for job-modellen (#2244). Semantisk binaer (on/off), men den
  // GAAR gennem evaluateFlagStage, og saa hoerer den hjemme her: bliver den
  // sat til `beta`, ser beta-testere job-modellen mens spillerne ser slots —
  // hvilket er praecis den udrulning A4b-moenstret beskriver med admin-preview.
  { key: "scout_system_enabled", area: "scouting", label: "Scouting — job-modellen" },
  // #3854: kapacitet pr. talentspejder + præcision efter den spejder, der lavede kigget. Seedet off; kun "on" tænder.
  { key: "scout_per_staff_3854", area: "scouting", label: "Scouting — kapacitet pr. spejder" },
  // #9160: kø til talentspejdere (næste ledige spejder tager næste opgave). Seedet off; kun "on" tænder.
  { key: "scout_queue_9160", area: "scouting", label: "Scouting — kø til spejderne" },
  // #9307: ændring af flaget kræver separat ejer-go; katalogposten ændrer ingen værdi.
  { key: "smart_signup_placement_enabled", area: "onboarding", label: "Smart ligaplacering ved tilmelding" },
  { key: "season_signup_enabled", area: "season", label: "Tilmelding til næste sæson" },
  { key: "race_stage_timeline", area: "race-day", label: "Etape-tidslinje" },
  { key: "race_day_development_enabled", area: "race-day", label: "Udvikling på løbsdage" },
  // #5124: kun visning (frontend). Beta foerst, ejer 1/10.
  { key: "season_matrix_mobile", area: "season", label: "Sæsonmatrix på mobil — ny visning" },
  // #6590: web push, on for alle siden 24/10 (#7153, målt i prod 13/11). Kræver VAPID_* på backend. Flip er ejer-only.
  { key: "push_enabled", area: "notifications", label: "Push-notifikationer" },
  // #8149: bottens private beskeder til spillere, seedet on. off kun på ejerens kør; beta = on (ingen viewer).
  { key: "discord_player_dm", area: "notifications", label: "Discord: bottens private beskeder til spillere" },
  // #6570: etapeside 2.0 er nu den eneste etapeside; ingen kode laeser noeglen. Den staar kun
  // tilbage fordi tre beta-noter i patch notes peger paa den (maerket "Now for everyone", se
  // PLAYER_VISIBLE_FLAG_KEYS). Fjernes noeglen eller raekken i app_config, falder de noter
  // tilbage til "beta" (#7260): ret noterne foerst, samme moenster som training_bulk_day.
  { key: "stage_page_v2", area: "race-day", label: "Etapeside 2.0" },
  // #6514: løbskort i kalenderen, status-prik og Løbshistorik. Seedet off (ejer 15/10).
  { key: "race_library_v2", area: "race-day", label: "Kalender-løbskort + Løbshistorik" },
  // #7003: etapeplan langs ruten (taktik), seedet off. Virker kun i løb på s5_profiles_v3.
  { key: "stage_plan_v1", area: "race-day", label: "Taktik — etapeplan langs ruten" },
  { key: "tactics_ready_7864", area: "race-day", label: "Taktik gjort klar del 1: holdplaner og ordre-pris" },
  // #7717: Hvorfor?-knappen i "Your day". Kun visning, seedet off.
  { key: "rider_why_button", area: "race-day", label: "Hvorfor?-knappen ved rytterne (Your day)" },
  // #7778: løbssiden v6 trin 1 (Resultater for en kørt etape). Kun visning, seedet off; beta først.
  { key: "race_page_v6", area: "race-day", label: "Løbssiden v6 — Resultater for en kørt etape" },
  // #7859: spoiler-skjoldet (løbssiden, neutrale resultat-notifikationer, indstillingen). Kun visning, seedet off.
  { key: "spoiler_shield_7859", area: "race-day", label: "Spoiler-skjold — skjul vinderen til etapen åbnes" },
  // #7879: talentmærker ved rytternavne. Kun visning, seedet off.
  { key: "talent_marks_7879", area: "squad", label: "Talentmærker ved rytternavne (Toptalent, Næste generation)" },
  // #2009: hover-miniprofil på rytternavne. Kun visning, seedet off; beta først (ejer 7/11).
  { key: "rider_hover_card", area: "squad", label: "Hover-miniprofil på ryttere" },
  // #9119: talentspejder v2 (faner Jobs/Reports, én rapporttabel, mission-sheet). Kun visning, seedet off.
  { key: "scouting_v2_9119", area: "squad", label: "Talentspejder v2: faner og én rapporttabel" },
  // #8725 (TASTE v2 M1): små labels i sentence case i stedet for versaler. Kun visning, seedet off; beta først.
  { key: "sentence_case_8725", area: "squad", label: "Design: små labels uden versaler (sentence case)" },
  // #9074 (TASTE P22): rytterdatabasen på den fælles TanStack-tabel. Kun visning, seedet off.
  { key: "tanstack_table_9074", area: "squad", label: "Design: rytterdatabasen og Trup på den nye fælles tabel (TanStack)" },
  // #9514: ens beskeder samles til én linje i Indbakken. Kun visning, seedet off.
  { key: "calm_inbox_9514", area: "notifications", label: "Indbakken: ens beskeder samles (underskrifter med akademiet)" },
  // #9514: sæsonskiftets beskeder bliver til højst tre, også som push. Seedet off.
  { key: "season_digest_9514", area: "notifications", label: "Indbakken: sæsonskiftet samles i højst tre beskeder" },
  // #9723: det nye Løbscenter (løbet først, resten af dagen, valgte divisioner). Kun visning, seedet off.
  { key: "race_centre_v2_9723", area: "race-day", label: "Løbscenter: løbet først, resten af dagen og valgte divisioner" },
  // #9329: hver tabel har sin egen kontakt til den færdige fælles tabel. Kun visning, seedet off; beta en dag før alle.
  ...TABLE_STAGE_FLAGS,
  // #6915/#9073: tastaturgenveje (? oversigt, / søgning, G + bogstav) og kittets React Aria-overlays. Kun visning, seedet off.
  { key: "keyboard_shortcuts_6915", area: "squad", label: "Design: tastaturgenveje (? oversigt, / søgning, G + bogstav)" },
  // #9447: sidetitler som menuen (fanerne er som i dag, ejer 25/12). Kun visning, seedet off.
  { key: "titles_tabcounts_9447", area: "squad", label: "Design: sidetitler med samme ord som menuen" },
  // #9447: tomme sider med rigtigt indhold, ellers én rolig linje. Kun visning, seedet off.
  { key: "empty_states_9447", area: "squad", label: "Design: tomme sider med rigtigt indhold (Ønskeliste, Transfers, rytterdatabasen)" },
  // #7535: den nye planlægningsside (løbsliste, ugeoversigt, trup-tabel, ruteprofil). Kun visning, beta først.
  { key: "planning_workbench", area: "race-day", label: "Ny planlægningsside (/planning/workbench)" },
  // #8419: den samlede planlægningsside som standard på /planning (kræver planning_workbench). Kun visning, seedet off.
  { key: "planning_v2_default_8419", area: "race-day", label: "Planlægning: den nye side som standard på /planning" },
  // #8049: den nye patch notes-side (uge for uge, efter område, arkiv pr. måned). Kun visning, seedet off.
  { key: "patch_notes_v2_8049", area: "onboarding", label: "Patch notes: ny side efter område og uge" },
  // #8045: løbsfilmen fortæller angrebet, mens det sker. Kun visning, seedet off.
  { key: "attack_story_8045", area: "race-day", label: "Løbsfilm: angrebet fortalt mens det sker (forspring, hentet eller holder)" },
  // #6350: meldingen kommer, når gruppen selv er fremme, og siger hvorfor den tabte tid. Kun visning, ikke seedet = off.
  { key: "film_own_time_6350", area: "race-day", label: "Løbsfilm: meldingen på det tidspunkt, gruppen selv er fremme" },
  // #7417: rytteren kan skifte opgave ved en hvilken som helst stigning. Kun skærmen; planen gemmes som før. Ikke seedet = off.
  { key: "choose_when_7417", area: "race-day", label: "Taktik: Vælg hvornår (skift opgave ved en hvilken som helst stigning)" },

  // ── Motorer og batch-jobs (spilleren ser resultatet, ikke kontakten) ──────
  { key: "race_engine_v2_enabled", area: "race-engine", label: "Løbsmotor v2" },
  { key: "race_engine_v3_scoring", area: "race-engine", label: "Løbsmotor v3 — scoring" },
  { key: "race_engine_v4", area: "race-engine", label: "Løbsmotor v4" },
  // #6156 (ejer 19/10): formtoppe/dyk i v4 under s5_profiles_v2. Seedet off; tændes ved sæsonskiftet.
  { key: "race_form_peaks", area: "race-engine", label: "Formtoppe i løbene" },
  // #7290: højdeprofilens bakker i motoren (kun s5_profiles_v3). Slukket; virker først når raceRunner er koblet.
  { key: "route_profile_hills", area: "race-engine", label: "Bakker fra højdeprofilen i motoren" },
  // #7236: loft på topgabet på dronningeetaper (kun s5_profiles_v3). Ikke seedet = off; kun "on"
  // tænder, "beta" læses som off (queenStageGap7236Flag.js). Ejer-only flip.
  { key: "queen_stage_gap_7236", area: "race-engine", label: "Dronningeetaper — loft på topgabet" },
  // #7635/#7636: etapeplanens "sat" kun ved en rigtig opdeling + resuméet krydstjekker filmen
  // (kun s5_profiles_v3). Seedet off; kun "on" tænder (stagePlanDroppedFront7635Flag.js). Ejer-only flip.
  { key: "stage_plan_dropped_front_7635", area: "race-engine", label: "Etapeplan — sat kun ved en rigtig opdeling af feltet" },
  // #7725: dagsformen i ord efter etapen (kun tidslinjen, aldrig resultatet). Seedet off; kun "on" tænder
  // (dayWords7725Flag.js). Ejer-only flip.
  { key: "day_words_7725", area: "race-engine", label: "Dagsform i ord efter etapen" },
  // #7644: loft på samlingens gevinst pr. km på lange nedkørsler (kun s5_profiles_v3). Seedet off; kun "on"
  // tænder, "beta" læses som off (descentRegroupCap7644Flag.js). Ejer-only flip.
  { key: "descent_regroup_cap_7644", area: "race-engine", label: "Lange nedkørsler — loft på samlingen" },
  // #7640: et klatre-split der kører frem hedder angreb, ikke underskud (kun s5_profiles_v3). Ikke seedet = off;
  // kun "on" tænder, "beta" læses som off (splitAttackCause7640Flag.js). Ejer-only flip.
  { key: "split_attack_cause_7640", area: "race-engine", label: "Klatre-split — angreb frem hedder angreb" },
  // #7557: spillerens gemte "lad andre jage" vinder over motorens egen jagt (kun s5_profiles_v3). Ikke seedet = off;
  // kun "on" tænder, "beta" læses som off (letGoOrder7557Flag.js). Ejer-only flip.
  { key: "let_go_order_7557", area: "race-engine", label: "Lad andre jage — ordren vinder" },
  // #7726: enkeltstart uden den ekstra terning (kun s5_profiles_v3, kun løb der ikke er startet). Seedet off;
  // kun "on" tænder, "beta" læses som off; "stop" er nødstop for løb i gang (ittNoDayRoll7726Flag.js). Ejer-only flip.
  { key: "itt_no_day_roll_7726", area: "race-engine", label: "Enkeltstart — uden den ekstra terning" },
  // #7733: fra etape 2 afgoer pulje og trup ikke laengere hvem der er i loebet (kun loeb der ikke er startet).
  // Seedet off; kun "on" taender, "beta" laeses som off; "stop" er noedstop for loeb i gang. Ejer-only flip.
  { key: "started_field_lock_7733", area: "race-engine", label: "Etapeløb — startfeltet holder til mål" },
  // #8180: formtoppens optakt læser alle træningsrækker for alle hold (kun løb der ikke er startet). Seedet off;
  // kun "on" tænder, "beta" læses som off; "stop" er nødstop for løb i gang (peakLeadupAllRows8180Flag.js). Ejer-only flip.
  { key: "peak_leadup_all_rows_8180", area: "race-engine", label: "Formtop — optakten læser alle hold" },
  // #7730: jagten afgøres af de hold der jager (kun s5_profiles_v3, kun løb der ikke er startet). Seedet off;
  // kun "on" tænder, "beta" læses som off; "stop" er nødstop for løb i gang (teamChase7730Flag.js). Ejer-only flip.
  { key: "team_chase_7730", area: "race-engine", label: "Jagten — afgøres af de hold der jager" },
  // #7855: troejejagt i etapeplanen (Hent point / Hent bjergpoint), kun s5_profiles_v3 og kun loeb der ikke er startet.
  // Seedet off; kun "on" taender, "beta" laeses som off; "stop" er noedstop for loeb i gang (jerseyHunt7855Flag.js). Ejer-only flip.
  { key: "jersey_hunt_7855", area: "race-engine", label: "Taktik — trøjejagt (Hent point / Hent bjergpoint)" },
  // #8799: selektion på kuperet og mellembjerg (#7645) + afslutninger på kuperet og bølget (#8189), kun s5_profiles_v3
  // og kun løb der ikke er startet. Seedet off; kun "on" tænder; "stop" er nødstop for løb i gang (hillySelection8799Flag.js). Ejer-only flip.
  { key: "hilly_selection_8799", area: "race-engine", label: "Kuperet — selektion og afslutninger (S6)" },
  // #6912: etapeloeb: feltet holder udbruddet paa afstand og henter det sent, paa alle linjeetaper. Paa bjerg ogsaa: et hold
  // holder afstanden til et ufarligt udbrud, kaptajnens sidste hjaelper spares, og jagten vurderes. Taendes foer long_attack_7884.
  // Kun s5_profiles_v3 og kun loeb der ikke er startet. Seedet off; kun "on" taender; "stop" er noedstop (breakawayHold6912Flag.js). Ejer-only flip.
  { key: "breakaway_hold_6912", area: "race-engine", label: "Etapeløb — udbruddet holdes på afstand og hentes sent" },
  // #9895: kaptajnen spurter i et etapeløbs massespurt, når spilleren beder om det, eller etapen passer ham.
  // Kun s5_profiles_v3 og kun etapeløb der ikke er startet. Seedet off; kun "on" tænder; "stop" er nødstop (raceStampedRule.js). Ejer-only flip.
  { key: "captain_bunch_sprint_9895", area: "race-engine", label: "Massespurt — kaptajnen kører om sejren" },
  // #5574: en hjælper kan køre sit eget løb, når kaptajnen er sat. Kun s5_profiles_v3 og kun løb der ikke er startet.
  // Seedet off; kun "on" tænder; "stop" er nødstop (raceStampedRule.js). Ejer-only flip.
  { key: "helper_if_captain_dropped_5574", area: "race-engine", label: "Taktik — hvis kaptajnen er sat" },
  // #8828: "Angrib på <sted>" i etapeplanen (langt angreb fra foden), kun s5_profiles_v3 og kun løb der ikke er startet.
  // Seedet off; kun "on" tænder; "stop" er nødstop for løb i gang (longAttack7884Flag.js). Ejer-only flip.
  { key: "long_attack_7884", area: "race-engine", label: "Taktik — Angrib på <sted>" },
  // #7884: en rytter kan selv angribe sent i et etapeløb, og manageren kan bede ham blive i feltet. Kun s5_profiles_v3 og kun løb
  // der ikke er startet. Seedet off; kun "on" tænder; "stop" er nødstop (ownLateAttack7884Flag.js, låst til motorens del er bygget). Ejer-only flip.
  { key: "own_late_attack_7884", area: "race-engine", label: "Løbet — ryttere, der selv angriber sent" },
  // #8737: positionssporet (race_stage_timelines.rider_track) til 2,5D-trackeren. Ren observation, aendrer aldrig
  // et resultat. Seedet off; kun "on" skriver sporet (riderTrack8737Flag.js). Ejer-only flip.
  { key: "rider_track_8737", area: "race-engine", label: "Løbsfilm — gem hver rytters position (til 2,5D-trackeren)" },
  // #9357: samlet holdklassement som UCI 2.6.016. Seedet off; kun "on" tænder, "beta" læses som off. Ejer-only flip.
  { key: "team_class_per_stage_9357", area: "race-engine", label: "Etapeløb — holdklassement: tre bedste tider pr. etape" },
  // #7715: meget traette ryttere paa en haard etape risikerer tidsgraensen, med maerke foer etapen (kun s5_profiles_v3 og kun
  // loeb der ikke er startet). Ikke seedet = off; kun "on" taender (timeLimitFatigue7715.js). Ejer-only flip.
  { key: "time_limit_fatigue_7715", area: "race-engine", label: "Tidsgrænsen — meget trætte ryttere" },
  { key: "race_day_engine_enabled", area: "race-engine", label: "Løbsdags-motor" },
  { key: "race_finalize_resumable_enabled", area: "race-engine", label: "Genoptagelig finalisering" },
  { key: "race_stage_atomic_resume_9615", area: "race-engine", label: "Etaperesultat og genoptagelsespunkt (#9615)" },
  { key: "race_notify_outbox_enabled", area: "race-engine", label: "Notify-kø — asynkron udsendelse" },
  { key: "stage_scheduler_enabled", area: "race-engine", label: "Etape-skemalægger" },
  { key: "ranking_shadow_enabled", area: "ops", label: "Ranglister — skyggeaggregater" },
  { key: "auto_calendar_enabled", area: "season", label: "Auto-kalender" },
  { key: "auto_entry_generator_enabled", area: "season", label: "Auto-tilmelding af felter" },
  { key: "auto_prize_enabled", area: "economy", label: "Auto-præmier" },
  // #5741: kill-switch for akademi-drift specifikt ved S3→S4-skiftet 27/9.
  // Fail-safe MODSAT resten af tavlen: manglende/fejlet læsning = true
  // (drift opkræves som i dag), se academyDriftFlag.ts.
  { key: "academy_drift_enabled", area: "economy", label: "Ungdomsdrift ved sæsonskifte" },
  // #4385: upkeep pr. seniorløbsdag i stedet for fladt ved sæsonstart. Fail-safe
  // OFF; "beta" læses som off (upkeepPerRaceDayFlag.ts). Flippes FØR sæsonskiftet.
  { key: "upkeep_per_race_day", area: "economy", label: "Upkeep pr. løbsdag (rejse og personale)" },
  // #6936: fjerner upkeep/rejse og personale, akademi-drift og facilitets-upkeep.
  // Fail-safe OFF; "beta" læses som off (economyNoUpkeepFlag.ts). Flippes FØR sæsonskiftet.
  { key: "economy_no_upkeep_v1", area: "economy", label: "Ingen upkeep, akademi-drift eller facilitets-upkeep" },
  { key: "season_cutover_enabled", area: "season", label: "Automatisk sæsonskifte" },
  { key: "season_end_pool_reseed", area: "season", label: "Sæsonslut — genfyld rytterpulje" },
  { key: "season_end_skip_division_movement", area: "season", label: "Sæsonslut — spring op/nedrykning over" },
  { key: "season_fatigue_reset_enabled", area: "season", label: "Sæsonslut — nulstil træthed" },
  // #6500: ingen daglig udvikling uden for managerhold (dailyTrainingEngine.js).
  // Sæsonskiftets aldring (#6499) læser ikke længere flaget; den kører altid.
  // Fail-safe OFF; "beta" læses som off. Ejer-only flip.
  { key: "development_v2_aging_enabled", area: "season", label: "Udvikling 2.0 del 1 — tilbagegang + kun managerhold udvikler sig" },
  // #6210: maks +1 pr. evne pr. rytter pr. dato (dailyTrainingEngine.js). Fail-safe
  // OFF; tændes med Udvikling 2.0. Ejer-only flip.
  { key: "ability_cap_per_date_enabled", area: "training", label: "Udvikling 2.0 — maks +1 pr. evne pr. dato" },
  // #3564: kurve B (D-058, developmentCurveBFlag.ts). Fail-safe OFF; "beta" læses som off. Ejer-only flip.
  { key: "development_curve_b", area: "training", label: "Udvikling 2.0 — kurve B (niveau og potentiale styrer, ikke alder)" },
  // #6110 trin 2: XP-modellen (developmentXpFlag.ts). Fail-safe OFF; "beta" læses som off;
  // gælder fra startdatoen development_xp_from_date; tal i private_config. Ejer-only flip.
  { key: "development_xp_model", area: "training", label: "Udvikling 2.0 — XP-modellen (fælles prisliste, potentiale giver XP)" },
  // #6853/#5764: pensioneret, koden læser den ikke (visningen er permanent). Rækken
  // bliver kun for patch notes-mærket.
  { key: "potential_single_number", area: "squad", label: "Udvikling 2.0 — potentiale: bedste rolle + typeboks (visning)" },
  // #9465: telefonens navigation, trin 1 (fem knapper, menu nedefra, ingen topbjælke). Kun visning, seedet off.
  { key: "phone_nav_9465", area: "squad", label: "Design: telefonens navigation (fem knapper, menu nedefra)" },
  // #7684: én prognose-kilde (potentialEstimateRead.js). Seedet off; rent visning. Ejer-only flip.
  { key: "potential_estimate_display", area: "squad", label: "Udvikling 2.0 — potentiale: ét skønnet tal fra én kilde" },
  // #6950 (Udvikling 2.0): Udviklingsscore B i motoren (developmentScoreWiring.js) og
  // catch-up via løb (raceCatchUpWiring.js). Fail-safe OFF; "beta" læses som off; tal i
  // serverens miljø; kræver ability_cap_per_date_enabled. Ejer-only flip.
  { key: "development_score_v2", area: "training", label: "Udvikling 2.0 — Udviklingsscore B styrer dagens udvikling" },
  // #7685: søndagsjob, holdskifte og nye kig skriver gemte potentiale-skøn. Fail-safe OFF;
  // "beta" læses som off. Ikke spiller-synlig; kræver private_config-kalibreringen. Ejer-only flip.
  { key: "potential_estimate_writes", area: "training", label: "Udvikling 2.0 — gemte potentiale-skøn (skrivning)" },
  // #8604: trend-prognosen (batch + læsning af rider_prognosis_trend). Seedet off; "beta" læses som off. Ejer-only flip.
  { key: "prognosis_trend_8604", area: "training", label: "Trend-prognose — hvor han topper, hvis han træner som hidtil" },
  { key: "race_day_catchup_enabled", area: "training", label: "Udvikling 2.0 — catch-up via løb (løbsdagens ekstra ens for alle hold)" },
  // #5950: løbsdag = hård dag + rolle-vægtet tillæg (raceDayRoleYield5950.js). Fail-safe OFF; tal i private_config. Ejer-only flip.
  { key: "race_day_role_yield_enabled", area: "race-day", label: "Udvikling 2.0 — løbsdag = hård dag + tillæg efter rolle" },
  // #5950 A: underkontakt (kræver race_day_role_yield_enabled). Fail-safe OFF. Ejer-only flip.
  { key: "race_day_role_base_day_enabled", area: "race-day", label: "Udvikling 2.0 — løbsdag: rollen styrer også basis-dagen" },
  { key: "season_documentary_llm_enabled", area: "season", label: "Sæson-dokumentar (LLM)" },
  { key: "ai_team_retire_enabled", area: "ops", label: "AI-hold — pensionering" },
  { key: "ai_pool_retirement_v2_enabled", area: "ops", label: "AI-pulje — pensionering v2" },
  { key: "rider_values_bulk_write_enabled", area: "market", label: "Ryttereværdier — bulk-skrivning" },
  { key: "auto_accept_enabled", area: "market", label: "Auto-accept-pris starter en åben auktion" }, // #2176: beta requires both parties.
  { key: "market_commitment_6181", area: "market", label: "Bud-forpligtelsesgate" }, // #2176: scoped beta, global on; no activation.
  // #6181 PR 3: pengelaas. Kun 'on' taender (beta = slukket, det er penge). Flip er ejer-only.
  { key: "sale_escrow_enabled", area: "market", label: "Pengelås — sælgers penge låses til holdskiftet" },
  // #8153: frigivelse midt i et etapeløb bestilles og udføres efter sidste etape. Kun 'on' tænder (penge). Ejer-only flip.
  { key: "release_defer_8153", area: "market", label: "Frigivelse midt i etapeløb venter til løbets slut" },
  { key: "rider_primary_type_from_distribution", area: "squad", label: "Rytter-generator: primær type fra mål-fordelingen" },
  { key: "alunta_reconcile_enabled", area: "billing", label: "Alunta-afstemning" },
  // #6923: spillernes roadmap-idéer (indsendelse og følg). Seedet off af migrationen; databasen læser samme række.
  { key: "player_ideas_6923", area: "social", label: "Roadmap: spillernes egne idéer (indsendelse og følg)" },
]);

const STAGE_FLAG_KEY_SET = new Set(STAGE_FLAGS.map((f) => f.key));

export function isStageFlagKey(key) {
  return STAGE_FLAG_KEY_SET.has(key);
}

export function findStageFlag(key) {
  return STAGE_FLAGS.find((f) => f.key === key) ?? null;
}

/**
 * Normalisér en raa app_config-vaerdi til det stadie tavlen skal VISE.
 * Bagudkompatibel praecis som evaluateFlagStage: boolean true/false fra det
 * gamle skema er on/off. Ukendt/manglende vaerdi vises som "off" — samme
 * fail-safe som motoren bruger, saa tavlen aldrig viser noget andet end det
 * spilleren faktisk faar.
 */
export function normalizeStageValue(value, key) {
  if (isAdminStage(key, value)) return ADMIN_STAGE;
  if (value === true || value === "on") return "on";
  if (value === "beta") return "beta";
  return "off";
}

/**
 * True hvis den raa vaerdi IKKE er en af de fire former stadie-modellen kender
 * (true/false/"on"/"beta"/"off"). Tavlen maerker saadan en raekke i stedet for
 * at lade som om den er "off" — den er en drift, ikke et valg.
 */
export function isUnknownStageValue(value, key) {
  if (value === null || value === undefined) return false; // "raekken findes ikke" = off, ikke drift
  if (typeof value === "boolean") return false;
  return !isValidFlagStage(value, key);
}

// #4948 · ALLOWLIST for det spiller-synlige flag-endpoint (GET /api/feature-flags,
// backend/api/featureFlagsApi.js). Kun noegler her kan nogensinde laeses og
// returneres derfra; resten af app_config (tal, tidsstempler, andre
// tre-tilstande, ops-flag) forlader aldrig serveren ad den vej. Hver noegle
// SKAL ogsaa staa i STAGE_FLAGS ovenfor, fordi endpointet evaluerer dem med
// evaluateFlagStage. Tilfoej kun et flag her naar en spillerflade skal kunne
// spoerge om det uden en mere specifik route at spoerge.
export const PLAYER_VISIBLE_FLAG_KEYS = Object.freeze([
  "auto_accept_enabled",
  // #8580: patch note 7.496 (dagsvaelgeren) gater paa denne kontakt (ON 22/11).
  "training_week_forecast",
  "race_engine_v4",
  "board_mandate_model_enabled",
  "training_tick_per_race_day",
  // #5274: HelpPage gater traeningsscore-blokken paa dette flag, saa spillere
  // ikke laeser om Score-kolonnen foer den er taendt for dem.
  "training_score_visible",
  // #5519: HelpPage gater den nye youthSquads-sektion paa dette flag, saa
  // U23/junior-hjaelpeteksterne foerst vises naar siderne faktisk er live.
  "youth_squad_pages",
  // #8931: HelpPage viser blokken om at deltage i ungdomsløb paa dette flag.
  "youth_join",
  // #6666: HelpPage gater optag 2.0-blokkene (profil, prognose) paa dette flag.
  "academy_intake_pull_enabled",
  // #4854: HelpPage gater traethedsgraense-blokken paa dette flag.
  "training_fatigue_rules",
  // #5124: SeasonMatrix vaelger mobilvisningen paa dette flag.
  "season_matrix_mobile",
  // #6000: HelpPage gater traeningsgruppe-blokken paa dette flag.
  "training_groups",
  // #6154: patch notes-siden laeser beta-noternes kontakt herfra, saa
  // maerket skifter til "Now for everyone" naar kontakten er on for alle.
  "rider_best_role_display",
  "training_programs",
  // #3564: HelpPage viser kurve B-tvillingerne (HELP_BLOCK_FLAGS/HELP_FAQ_FLAGS) paa dette flag.
  // Binaert (se PLAYER_VISIBLE_BINARY_FLAG_KEYS): "beta" er off, ogsaa for beta-gruppen.
  "development_curve_b",
  // 7.361: beta-noterne for etapeside 2.0 og bulk-dag skifter til
  // "Now for everyone", naar kontakterne er on for alle.
  // training_bulk_day: kun patch-noten laeser den (kodekontakten er fjernet,
  // #6523 krav 5); raekken i app_config bliver staaende for noten.
  "stage_page_v2",
  "training_bulk_day",
  // #6110 Udvikling 2.0 del 1: HelpPage gater de nye blokke paa disse flag, saa
  // Hjaelp foerst beskriver aldring, potentiale, maks +1 og Dagens beslutning
  // naar de er taendt for spilleren.
  "development_v2_aging_enabled",
  "potential_single_number",
  // #9465: Layout vaelger telefonens nye navigation paa dette flag (kun visning; beta = beta-testerne).
  "phone_nav_9465",
  // #7684: skønnets flader og Hjaelp skifter paa dette flag (byggetrin 6).
  "potential_estimate_display",
  // #7824: navnecellen, rytterprofilen og Hjaelp viser mestertroejerne paa dette flag.
  "champion_jerseys_7824",
  "ability_cap_per_date_enabled",
  "training_decision_card",
  // #5319: sessionsvaelgerne og Hjaelp viser v3-kataloget paa dette flag.
  "training_catalog_v3",
  // #7533: beta-noten for kalendertabellen og Loebshistorik skifter til
  // "Now for everyone", naar kontakten er on for alle.
  "race_library_v2",
  // #7536: HelpPage gater blokken om traening paa en dato med loeb paa dette flag.
  "condition_v2_race_date_training_day",
  // #7636: etapeplanens resumé krydstjekker filmen paa dette flag (binaert, som motoren).
  "stage_plan_dropped_front_7635",
  "tactics_ready_7864",
  // #7717: "Your day" viser Hvorfor?-knappen paa dette flag.
  "rider_why_button",
  // #7778: loebssiden vaelger v6-rammen (Resultater for en koert etape) paa dette flag.
  "race_page_v6",
  // #7859: Hjaelp og preview-mocken laeser spoiler-skjoldets kontakt herfra (siden selv spoerger /api/me/spoiler-shield).
  "spoiler_shield_7859",
  // #7879: navnecellen, rytterprofilen og Hjaelp viser talentmaerkerne paa dette flag.
  "talent_marks_7879",
  // #2009: rytternavnene viser hover-miniprofilen paa dette flag.
  "rider_hover_card",
  // #9119: /scouting vaelger v2-siden (faner, rapporttabel, mission-sheet) paa dette flag.
  "scouting_v2_9119",
  // #8049: patch notes-siden vaelger den nye side paa dette flag (ogsaa for udloggede, naar det er on).
  "patch_notes_v2_8049",
  // #8045: loebsfilmen fortaeller angrebet kronologisk paa dette flag.
  "attack_story_8045",
  // #6350: loebsfilmens meldinger foelger gruppens egen tid paa dette flag.
  "film_own_time_6350",
  // #7417: taktiksiden viser knappen "Vælg hvornår" paa dette flag.
  "choose_when_7417",
  // #5574 og #9895: Hjaelp viser svarene paa disse kontakter. Taktiksiden spoerger loebet selv (GET team-orders).
  "helper_if_captain_dropped_5574",
  "captain_bunch_sprint_9895",
  // #7725: Hjaelp viser svaret om dagsformen i ord paa dette flag (binaert, som motoren).
  "day_words_7725",
  // #7801: Hjaelp viser traethed lige nu og regel-teksten paa dette flag (binaert, som motoren).
  "fatigue_now_7801",
  // #8548/#8549: patch note 7.506 (rotation og ugeblokke) gater paa disse kontakter,
  // saa maerket skifter til "Now for everyone", naar de er on for alle.
  "training_rotation",
  "training_week_priority",
  // #8592: patch note 7.535 ("Kun denne dag") gater paa denne kontakt (taendt 28/11).
  "training_day_override_8592",
  // #7535: den nye planlaegningsside (/planning/workbench) findes kun paa dette flag.
  "planning_workbench",
  // #8419: /planning viser den nye side som standard paa dette flag (kun sammen med planning_workbench).
  "planning_v2_default_8419",
  // #8031: beta-noten om Træn nu-kvitteringen skifter til "Now for everyone", naar kontakten er on for alle.
  "training_train_now_instant",
  // #7741: bonusmaerket i traeningskvitteringen og teksterne om bonussen foelger dette flag (beta = beta-testerne, som motoren 16/11).
  "training_train_now_bonus",
  // #6181: Hjaelp siger, hvornaar saelgeren faar pengene, paa dette flag (binaert, som pengelaasen).
  "sale_escrow_enabled",
  // #6490: traeningssiden vaelger laesevej paa dette flag (binaert, som backend og peak-signalet).
  "training_history_from_ticks_6490",
  // #7855: Hjaelp og patch-noten laeser troejejagtens kontakt herfra (binaert, som motoren: kun "on").
  "jersey_hunt_7855",
  // #6110: Hjaelp viser XP-tvillingerne (HELP_BLOCK_FLAGS/HELP_FAQ_FLAGS) paa dette flag (binaert, som kurve B).
  "development_xp_model",
  // #7947: traeningssiden viser I dag-fanen i R5-udgaven paa dette flag (binaert: kun "on").
  // #8570: Hjaelp gater Let/Mellem/Haard-teksterne paa dette flag (binaert: motoren laeser kun "on").
  "training_effort_levels",
  // #8725: Layout saetter data-sentence-case paa <html> paa dette flag (kittets labels i sentence case).
  "sentence_case_8725",
  // #7947 W1 v2: Program-fanens ugeplan og Grupper-fanen paa dette flag. Kun skaermen, ingen
  // regler, saa "beta" viser den for beta-testere (ejer 30/11: beta foerst).
  "training_w1_v2",
  // #6923: roadmap-siden viser indsendelse og følg paa dette flag; databasen haandhaever samme raekke.
  "player_ideas_6923",
  // #9074: rytterdatabasen vaelger den faelles TanStack-tabel paa dette flag (kun visning; beta = beta-testerne).
  "tanstack_table_9074",
  // #9514: Indbakken og menuens ulaest-tal samler ens beskeder paa dette flag (kun visning).
  "calm_inbox_9514",
  "season_digest_9514",
  // #9723: Løbscenteret vaelger den nye side paa dette flag (kun visning; beta = beta-testerne).
  "race_centre_v2_9723",
  // #9329: hver tabel vaelger den faerdige faelles tabel paa sin egen kontakt (kun visning; beta = beta-testerne).
  ...TABLE_FLAG_KEYS,
  // #9785: siden "Sæsonskiftet" og linjen til den hentes kun, når kontakten er tændt (kun visning; beta = beta-testerne).
  "season_change_page_9785",
  // #6915: Layout henter tastaturgenvejene paa dette flag (kun visning; beta = beta-testerne).
  "keyboard_shortcuts_6915",
  // #9447: PageHeader og fanerækkerne vælger titel og fanetal på dette flag (kun visning; beta = beta-testerne).
  "titles_tabcounts_9447",
  // #9447: de tomme sider vælger den nye udgave på dette flag (kun visning; beta = beta-testerne).
  "empty_states_9447",
  // #3854: patch-noten 7.597 laeser spejderkapacitetens kontakt herfra (binaert som motoren: "beta" = slukket).
  "scout_per_staff_3854",
  // #9357: Hjaelp skifter forklaringen af holdklassementet paa denne kontakt (binaert som motoren: "beta" = slukket).
  "team_class_per_stage_9357",
  // #7250: Hjaelp viser afsnittet om paamindelsen, naar den sendes (binaert: "beta" = slukket).
  "season_transition_reminder_enabled",
  // #9248: Hjaelp skifter "Traen nu"-teksten paa denne kontakt (binaert som databasen: "beta" = slukket).
  "training_race_slot_guard_9248",
  // #8875: Hjaelp, Regler og Finansers rundvisning skifter tekst paa denne kontakt (binaert som databasen: "beta" = slukket).
  "auctions_cross_season_8875",
  // #8531: Hjaelp skifter aldringens tekst paa denne kontakt (binaert som motoren: "beta" = slukket).
  "gradual_aging_8531",
  // #6912/#7884: Hjaelp skifter teksten om Jag og viser angrebsstederne paa disse (binaert som motoren: "beta" = slukket).
  "breakaway_hold_6912",
  "long_attack_7884",
]);

// #3564: spiller-synlige flag som serveren selv laeser binaert (kun "on" taender,
// "beta" = off). Endpointet svarer derfor false for ALLE viewers paa "beta", saa
// en flade aldrig beskriver en model motoren ikke koerer for beta-gruppen.
// #7536: condition_v2_race_date_training_day laeses ogsaa kun som "on" af motoren
// (conditionModelV2Flag.isRaceDateTrainingDayEnabled).
// #9435 pakke 0: afledte spiller-flag. De findes IKKE som raekker i app_config og er ikke
// stadie-flag; endpointet regner dem ud af en anden konfiguration og sender kun ja/nej.
//  - training_midnight_settlement: dagens dato afregnes kl. 24 (training_midnight_from naaet).
export const PLAYER_DERIVED_FLAG_KEYS = Object.freeze(["training_midnight_settlement"]);

export const PLAYER_VISIBLE_BINARY_FLAG_KEYS = Object.freeze(["development_curve_b", "condition_v2_race_date_training_day", "stage_plan_dropped_front_7635", "day_words_7725", "fatigue_now_7801", "sale_escrow_enabled", "training_history_from_ticks_6490", "jersey_hunt_7855", "development_xp_model", "training_effort_levels", "scout_per_staff_3854", "team_class_per_stage_9357", "season_transition_reminder_enabled", "training_race_slot_guard_9248", "auctions_cross_season_8875", "gradual_aging_8531", "breakaway_hold_6912", "long_attack_7884"]);
