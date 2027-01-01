// backend/lib/engine/v4/types.ts
// Race Engine v4 F2 (#4030, #3855): ALLE kontrakter for motor-kernen.
// SSOT: docs/superpowers/specs/2026-08-21-race-engine-v4-f2-core-design.md §2-3.
// Mor-spec: docs/superpowers/specs/2026-08-20-race-engine-v4-intra-stage-design.md §3.2-3.5.
//
// FROSSET FØRST: dette modul aendres kun af arkitekten. Fase B-workers bygger
// mekanik-implementeringer imod de eksporterede hook-typer nederst i filen.
//
// RENHED: type-only fil (100% erasable) — ingen imports fra oevrigt backend,
// ingen runtime-kode overhovedet. abilityRegistry/raceRoles/routeSegments'
// RUNTIME-vaerdier er bevidst IKKE importeret her (ville braekke renheds-graensen);
// de tilsvarende litteral-unions er kopieret 1:1 nedenfor og skal holdes i sync
// manuelt hvis kilderne aendrer sig (samme "duplikering er etableret moenster"-
// begrundelse som stableSeed/mulberry32 i rng.ts).

// ── Evner (kopi af abilityRegistry.js REGISTRY_ABILITY_KEYS, 15 noegler) ──────
export type AbilityKey =
  | "climbing"
  | "time_trial"
  | "flat"
  | "tempo"
  | "sprint"
  | "acceleration"
  | "punch"
  | "endurance"
  | "recovery"
  | "durability"
  | "descending"
  | "cobblestone"
  | "positioning"
  | "aggression"
  | "tactics";

// ── Rytterrolle (kopi af raceRoles.js VALID_RACE_ROLES) ───────────────────────
// #5981 (KUN s5_profiles_v3, live): "co_captain" = delt kaptajn (mechanics/sharedCaptain.ts).
export type RiderRole = "captain" | "sprint_captain" | "helper" | "hunter" | "free_role" | "co_captain";

// M12 (effort-styring, ejer-valg 20/8 §4). WIRET 6/9 (#4632, model C):
// segmentLoop.ts's `tickGroupRiders` ganger mechanics/effortCost.ts's
// `effortDemandMultiplier(effort)` paa rytterens KRAFTKRAV (ikke paa CP'en),
// og mechanics/breakaway.ts udelukker 'grupetto' fra udbruds-kandidaterne.
// Feltet er dermed ikke laengere baaret-men-ubrugt.
//
// #4632 (loebsdagens intention, ejer 5-6/9): udvidet fra tre til FEM trin —
// samme enum som v3's raceRoles.js VALID_EFFORTS_FIVE_STEP og DB-constraint'en
// paa race_stage_roles.effort, 1:1. De tre oprindelige vaerdier beholder navn OG
// semantik; 'grupetto' og 'all_out' er de nye yderpunkter, saa M12 arver
// skalaen i stedet for at genopfinde den.
// SSOT: docs/superpowers/specs/2026-09-03-race-day-intention-decision.md §4/§6.
export type EffortLevel = "grupetto" | "save" | "normal" | "protect" | "all_out";

// ── Rute-model v2 (F1, deles med kalenderen) ──────────────────────────────────
// Segment-felterne matcher backend/lib/routeSegments.js's buildSegments()-output
// 1:1 (kind-diskriminerede felter) — v4-kernen laeser F1's segmentliste raat.

export type ClimbCategory = "HC" | "1" | "2" | "3" | "4";

export type FlatSegment = { kind: "flat"; from_km: number; to_km: number };
export type RollingSegment = { kind: "rolling"; from_km: number; to_km: number };

export type ClimbSegment = {
  kind: "climb";
  from_km: number;
  to_km: number;
  category: ClimbCategory;
  avg_gradient: number;
  top_elevation_m: number;
};

export type DescentSegment = {
  kind: "descent";
  from_km: number;
  to_km: number;
  technicality: 1 | 2 | 3;
};

export type CobblesSegment = {
  kind: "cobbles";
  from_km: number;
  to_km: number;
  sector_name: string;
  stars: 1 | 2 | 3 | 4 | 5;
};

export type Segment = FlatSegment | RollingSegment | ClimbSegment | DescentSegment | CobblesSegment;
export type SegmentKind = Segment["kind"];

// Vejr-fordeling v1 (routeSegments.js WEATHER_WEIGHTS): sun/overcast/rain/wind.
export type WeatherKind = "sun" | "overcast" | "rain" | "wind";
export type Weather = { kind: WeatherKind; wind_exposure: number };

// Waypoint-kontrakt uaendret fra racePassages.js (#2410 §2.2).
export type Waypoint = {
  kind: "kom" | "sprint" | "finish";
  index: number;
  name: string;
  km: number;
  category?: ClimbCategory;
  summit_finish?: boolean;
};

// Profil-typer (raceStageProfileGenerator.js FINALE_WEIGHTS_BY_PROFILE-noegler).
export type ProfileType =
  | "flat"
  | "rolling"
  | "hilly"
  // #6369 Fase 0 (S5, ADDITIVT): mellembjerg. Ordforraadet bor i backend/lib/stageProfileTypes.js.
  // Motoren har ingen egen adfaerd for typen endnu (Spor 2, bag regel-revision s5_profiles_v1);
  // ingen etape har typen foer S5-generatoren skriver den.
  | "medium_mountain"
  | "mountain"
  | "high_mountain"
  | "cobbles"
  // gravel (#4105): additiv udvidelse af profil-UNIONEN, ikke af StageInput/StageOutput's
  // form. Segment-modellen er UAENDRET: en grus-sektor bliver et "cobbles"-segment, fordi
  // fysikken er den samme (loest/ujaevnt underlag, lav laesgevinst, hoej styrt-risiko) og
  // ejer-rammen 3/9 er "naesten samme type der er god til den slags loeb". Forskellen
  // mellem grus og brosten bor i etapens profile_type + demand_vector, ikke i segmentet.
  | "gravel"
  | "classic"
  | "itt"
  | "itt_hilly"
  | "ttt";

// Finale-typer (raceStageProfileGenerator.js FINALE_WEIGHTS_BY_PROFILE-vaerdier).
export type FinaleType =
  | "bunch_sprint"
  | "reduced_sprint"
  | "punch"
  | "breakaway"
  | "descent"
  | "long_climb"
  | "solo_tt"
  // #6369 Fase 0 (S5, ADDITIVT): flad spurt (S5-navnet for bunch/reduced), stigende spurt
  // (#6362) og mur (#6363). Ingen motor-adfaerd endnu (Spor 2, bag s5_profiles_v1).
  | "flat_sprint"
  | "uphill_sprint"
  | "wall_finish";

export type RouteV2 = {
  distance_km: number;
  profile_type: ProfileType;
  finale_type: FinaleType | null;
  segments: Segment[];
  weather: Weather;
  waypoints: Waypoint[];
};

// ── Kerne-kontrakten (§2, frossen) ────────────────────────────────────────────

export type Entrant = {
  rider_id: string;
  abilities: Record<AbilityKey, number>; // 0-99, abilityRegistry-skala
  role: RiderRole;
  effort: EffortLevel;
  condition: number; // 0-1, dag-til-dag-slid (M7 forbruger i F3; F2 baerer feltet)
  // M16 holdspil (#4246, ADDITIVT og VALGFRIT). Auditten 5/9: "Holdspillet
  // findes ikke i v4 ... kraever et hold-id paa rytteren, som den frosne
  // kontrakt ikke har. Ved et flip forsvinder baade hjaelperens pris og
  // kaptajnens fordel" (mod v3's buildTeamContext, raceSimulator.js:295-320).
  //
  // VALGFRIT, ikke paakraevet: de fire golden fixtures og enhver haandbygget
  // testliste er skrevet UDEN feltet, og et hold-id er per konstruktion det
  // eneste der kan taende holdspillet (mechanics/teamPlay.ts kraever et
  // ikke-tomt team_id paa BAADE leder og hjaelper). En startliste uden feltet
  // koerer derfor praecis som foer — "bygget" og "koblet ind" kan skilles ad
  // uden at regenerere en eneste fixture.
  //
  // ROLLE er IKKE hold: `role` siger hvad rytteren skal i dag, `team_id` hvem
  // han koerer for. v3 kraever begge (buildTeamContext springer enhver
  // entrant uden team_id ELLER race_role over), og v4 goer det samme.
  team_id?: string | null;
  // #6156 (valgfrit): rytterens form (rider_condition.form, 0-100). Broen saetter
  // det kun under official_times_v3; udeladt = byte-identisk med foer.
  form?: number | null;
  // #6156 (ejer 21/10, KUN s5_profiles_v2 + race_form_peaks): formtoppens tillaeg
  // (positiv) eller dykket bagefter (negativ) i formpoint paa etapedagen, som et EGET
  // led oven i formen. Klemmes IKKE af formens 0-100-skala, saa en rytter med form 100
  // ogsaa faar sin top. Udeladt = ingen top/dyk paa dagen (byte-identisk med foer).
  form_peak_points?: number | null;
  // #5982 (valgfrit, KUN s5_profiles_v3): luksushjaelper (mechanics/luxuryHelper5982.ts). Rollen er "helper";
  // entrantAdapter saetter markoeren fra race_role 'luxury_helper'. Udeladt = byte-identisk med foer.
  luxury_helper?: true;
};

// M5 (udbruds-ordrer)/M6 (leadout)/M14 (AI-taktik). Formen er en AABEN
// konvolut (`kind` + `params`), ikke en lukket kontrakt: hver mekanik
// fortolker sin egen `kind` og ignorerer resten (`mechanics/breakaway.ts`'s
// `parseBreakawayOrders` for "team_tactics", `mechanics/leadout.ts`'s
// `parseLeadoutOrders` for "leadout").
//
// BEVIDST IKKE FROSSET TIL T3-FORMEN (#4615): tactics-orders-specens
// `{team_id, breakaway_stance, riders[]}` er den form spilleren og AI'en
// producerer — `orders/teamOrdersAdapter.ts` og `ai/teamOrderContract.ts`
// baerer den. Men rolle-vs-ordre-modsigelsen (#4246: `hunter` vs `try_break`,
// `sprint_captain` vs `leadout_for`) er ejer-gated og IKKE afgjort her. At
// fryse konvolutten om til T3 nu ville laase netop den beslutning ind i en
// frossen kontrakt. Konvolutten baerer derfor begge vokabularer side om side
// indtil #4246 er afgjort; naar den er det, kollapser wrapperne til identitet.
export type TeamOrder = {
  team_id: string;
  kind: string;
  params?: Record<string, unknown>;
};

export type StageInput = {
  route: RouteV2;
  startlist: Entrant[];
  orders: TeamOrder[];
  seed: string; // etape-seed (commit-reveal-moenstret, jf. raceSimulator.stableSeed)
  tuning: EngineTuning;
  // Ungdomsloeb (ADDITIVT og VALGFRIT, ejer 28/9): loebets trup. Laeses KUN af
  // M15's tidsgraense (mechanics/timeLimit.ts timeLimitTuningFor). Udeladt,
  // null eller "senior" = seniorreglen, bit-identisk med foer.
  squad?: "senior" | "u23" | "junior" | null;
  // #5914 (ADDITIVT og VALGFRIT): foererne af point- og bjergkonkurrencen ved
  // etapens start. Laeses KUN af M9's passager (mechanics/bonusSeconds.ts):
  // troejefoereren kaemper altid om en passage, ogsaa i feltet. Udeladt/null =
  // ingen foerer (1. etape, endagsloeb), bit-identisk med foer for fixtures.
  jersey_leaders?: JerseyLeaders | null;
  // #5955 (ADDITIVT og VALGFRIT, #5984 Task 2): loebets bundne taktiske regel-
  // revision, afgjort af runneren ved foerste etape-claim. Udeladt/null/"legacy"
  // = de taktiske regler fra foer #5955, bit-identisk for fixtures og igangvaerende
  // loeb. Delte korrekthedsrettelser gaelder begge revisioner.
  rules_revision?: RulesRevision | null;
  // #5978 (ADDITIVT og VALGFRIT, #5984 Task 4): det PUBLICEREDE klassement FOER
  // etapen for dagens startere. Laeses KUN under rules_revision "orders_gc_v1"
  // (mechanics/gcThreat.ts); legacy ignorerer feltet helt. Udeladt under
  // orders_gc_v1 = "missing" (aerlig diagnose, aldrig et opdigtet nul-hul).
  gc_context?: GcContext | null;
  // #7236 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): loft paa favoritgabet over sidste top paa bjerg med kort nedkoersel. Udeladt = som foer.
  queen_stage_gap_7236?: true | null;
  // #7715 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): alvor pr. rytter med risiko for tidsgraensen (mechanics/timeLimit.ts). Tomt kort = taendt uden ramte. Udeladt = som foer.
  time_limit_fatigue_7715?: Readonly<Record<string, number>> | null;
  // #7635 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): etapeplanens "sat" kun bag en rigtig front (stagePlanEngine.ts). Udeladt = som foer.
  stage_plan_dropped_front_7635?: true | null;
  // #7640 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): et klatre-split der koerer FREM (angreb) faar aarsagen "attack". Kun event-feltet cause; udeladt = som foer.
  split_attack_cause_7640?: true | null;
  // #7644 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): loft paa samlingens gevinst pr. km paa lange nedkoersler (mechanics/descentRegroup6486.ts). Udeladt = som foer.
  descent_regroup_cap_7644?: true | null;
  // #8799 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): én kontakt for dalens selektion paa kuperet og mellembjerg
  // (#7645, mechanics/timeModel.ts) og afslutningen paa kuperet/boelget efter dagens haardhed (#8189, mechanics/hillyFinish8189.ts).
  // Broen saetter feltet kun for et loeb stemplet til kontakten ved foerste etape. Udeladt = som foer.
  hilly_selection_8799?: true | null;
  // #8824: den lokale observation giver ikke i sig selv en ny log. Ingen tilvalg i broen.
  chase_evidence_8824?: true | null;
  chase_film_8824?: true | null;
  // #7726 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): enkeltstarten koeres uden dagsudsving (mechanics/individualTimeTrial.ts). Udeladt = som foer.
  itt_no_day_roll_7726?: true | null;
  // #6649 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3 + app_config day_form_6649): dagsformen med forklaring
  // (mechanics/dayForm6649.ts). Broen saetter feltet kun naar kalderen eksplicit sender
  // dayForm6649=true (raceRunner: kun ved app_config day_form_6649 = "on"). Udeladt = den gamle dagsform.
  day_form_6649?: true | null;
  // #6912 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): forspringskurven (mechanics/breakawayCurve6912.ts). Udeladt = som foer.
  breakaway_curve_6912?: true | null;
  // De to naeste: broen saetter kun true (motorens egne konstanter i tuning.ts); egne tal er kun til proever og maalinger.
  // #7884 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): prisen for et angreb fra et valgt sted (mechanics/longAttack7884.ts).
  attack_energy_7884?: true | import("./mechanics/longAttack7884.ts").AttackEnergy7884 | null;
  // #6912 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): udbruddet holdes paa afstand og hentes sent (mechanics/lateCatch6912.ts).
  late_catch_6912?: true | import("./mechanics/lateCatch6912.ts").LateCatchTuning | null;
  // #6912 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): udbrudsreglerne paa bjerg (mechanics/breakawayHold6912.ts).
  // Broen saetter kun true; delene hver for sig er kun til proever og maalinger. Udeladt = som foer.
  breakaway_hold_6912?: true | import("./mechanics/breakawayHold6912.ts").HoldParts6912 | null;
  // #9895 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): kaptajnen maa spurte i etapeloebets massespurt (mechanics/captainSprint9895.ts). Udeladt = som foer.
  captain_bunch_sprint_9895?: true | null;
  // #5574 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): "Hvis kaptajnen er sat" (mechanics/helperOwnRace5574.ts). Udeladt = som foer.
  helper_if_captain_dropped_5574?: true | null;
  // #7730 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): jagt-gulvets maal afgoeres af de hold der jager (mechanics/chaseGroup.ts). Udeladt = som foer.
  team_chase_7730?: true | null;
  // #7855 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): troejejagten i etapeplanen (Hent point / Hent bjergpoint,
  // mechanics/jerseyHunt7855.ts). Udeladt = opgaverne findes ikke, som foer.
  jersey_hunt_7855?: true | null;
  // #8828 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3, SLUKKET): "Angrib paa <sted>" i etapeplanen (langt angreb
  // fra foden, mechanics/longAttack7884.ts via stagePlanEngine.ts). Broen saetter feltet kun for et loeb
  // stemplet til kontakten long_attack_7884 ved foerste etape. Udeladt = planen koeres uden stederne, som foer.
  long_attack_7884?: true | null;
  // #8828: kun lokale motorprøver. Ingen af felterne kommer fra et løbsstempel eller en spillerordre.
  attack_launch_8828?: boolean;
  heavy_legs_8828?: Readonly<Record<string, "attempt" | "save">>;
  follow_wheel_8828?: Readonly<{ rider_id: string; target_id: string }>;
};

/** #5955: taktisk regel-revision. Kun "orders_gc_v1" aktiverer ordrestyret morgenudbrud. */
export type RulesRevision = import("../../raceEngineRulesRevision.ts").RaceRulesRevision;

/** #5978: én rytters plads i det publicerede klassement foer etapen. */
export type GcStanding = { rider_id: string; rank: number; gap_seconds: number };

/**
 * #5978: GC-konteksten etapen afvikles med. Eksplicitte tilstande i stedet for
 * en tom liste der kunne laeses som "alle staar lige":
 *   "standings"   = publiceret klassement foer etapen (kun aktuelle startere)
 *   "first_stage" = etapeloebets foerste etape: intet klassement endnu
 *   "one_day"     = endagsloeb: ingen GC, ingen GC-reaktion
 *   "missing"     = et etapeloeb uden brugbart klassement (diagnosticeres)
 */
/**
 * #6818 (ejer 21/10, KUN s5_profiles_v2): én etape i loebet til den loebsspecifikke
 * klassementsevne (gcThreat.raceGcAbilityModel): profiltypen og etapens egne krav.
 */
export type GcStageDemand = { stage_number: number; profile_type: string; demand: Readonly<Partial<Record<AbilityKey, number>>> };

export type GcContext =
  // #5978 (ADDITIVT, valgfrit, KUN orders_gc_v3): stages_remaining = etaper tilbage efter i dag.
  // #6818 (ADDITIVT, valgfrit, KUN s5_profiles_v2): race_gc_stages = loebets etaper (alle) til den
  // loebsspecifikke klassementsevne. Udeladt = den faste evne (klatring/tempo/enkeltstart) som foer.
  | { status: "standings"; stage_number: number; leader_id: string | null; standings: readonly GcStanding[]; stages_remaining?: number; race_gc_stages?: readonly GcStageDemand[] }
  | { status: "first_stage"; stage_number: number }
  | { status: "one_day" }
  | { status: "missing"; stage_number?: number };

/**
 * #5978: et holds GC-reaktion paa én etape (EngineState.team_reactions).
 * Arbejdet er KUMULATIVT for hele etapen: det nulstilles aldrig pr. segment,
 * pr. pause eller pr. ny trussel. `preventive_work` er det der taeller mod
 * "lad gaa"-undtagelsens begraensede budget; `neutral_work` er diagnostik.
 * INTERN simulations-tilstand: budget og arbejde naar aldrig en event-param.
 */
export type TeamReactionStatus = "idle" | "reacting" | "exhausted";
export type TeamReactionMode = "neutral" | "preventive";
export type TeamReactionState = {
  status: TeamReactionStatus;
  mode: TeamReactionMode | null;
  neutral_work: number;
  preventive_work: number;
  /** Seneste kvalitative start-/stop-grund (samme ordforraad som eventsene). */
  reason: string | null;
};

export type JerseyLeaders = {
  points?: string | null;
  kom?: string | null;
  // #6937 B1 (KUN s5_profiles_v3): bjergkonkurrencens forreste foer etapen (mechanics/komJersey6937.ts).
  kom_hunters?: readonly string[] | null;
};

// #2410-taksonomien er AABEN for tilfoejelser (forward-kompatibel: ukendte typer
// ignoreres tavst af aftagere) — derfor er `type` en kendt-litteral-union UNIONET
// med `string`, ikke en lukket union. `(string & {})` bevarer autocomplete for de
// kendte vaerdier uden at forbyde nye.
export type KnownTimelineEventType =
  | "stage_start"
  | "breakaway_formed"
  | "gap_update"
  | "valley_chase_8824"
  | "kom_passage"
  | "intermediate_sprint"
  | "breakaway_caught"
  | "breakaway_survived"
  // #6185 del 2 (ADDITIV, KUN orders_gc_v3): udbrydere sat af fra udbruddet (mechanics/chaseGroup.ts).
  | "breakaway_dropped"
  | "peloton_splits"
  // #4971 (ADDITIV): kvittering for at en gruppe blev opslugt af en anden i
  // segmentLoop's merge-trin. Uden den kunne tidslinjens sidste udsagn om en
  // rytter pege paa et gruppe-id der aldrig naaede at optraede i et snapshot.
  | "group_merged"
  | "incident"
  | "favorite_crack"
  | "finale_attack"
  | "attack_story"
  | "sprint_decided"
  | "finish"
  | "gc_change"
  // #6804 P2 (ADDITIV, KUN s5_profiles_v3): forspringet vokser forbi det feltet tolererer,
  // fordi intet hold vil jage (mechanics/breakawayV3_6804.ts). params: { group_id }.
  | "breakaway_unchased"
  // #7730 (ADDITIV, KUN kontakten team_chase_7730): jagten naaede ikke hullet ned i tide, og hvorfor.
  // params: { group_id, reason, team_ids }. Kun arter og hold, aldrig tal (fog-gate #1791).
  | "breakaway_chase_short"
  // #6912 (ADDITIV, KUN kontakten breakaway_hold_6912): et hold holder afstanden til et ufarligt udbrud
  // (mechanics/breakawayHold6912.ts, HoldEventParams6912).
  | "breakaway_hold_6912"
  // #6641/#7280 (ADDITIV, alt ud-pakken, KUN s5_profiles_v3): params { rider_id }.
  | "all_out_gain"
  | "all_out_cracked";

/** #8824: én bogført føring pr. rytter på stykket. Et forsvar kan gælde flere grupper. */
export type ValleyTurn8824 = {
  rider_id: string;
  team_id: string;
  group_id: string;
  /** Gruppens passage ved stykkets start. Ingen påstand om en bestemt rækkefølge i gruppen. */
  entry_time_seconds: number | null;
} & (
  | { role: "chase"; ahead_group_id: string }
  | { role: "defend"; behind_group_ids: string[] }
);

/** Afstand ved samme vejpunkt. Manglende sammenligningsgrundlag er aldrig et nulhul. */
export type ValleyGap8824 = {
  group_id: string;
  ahead_group_id: string;
  from_gap_seconds: number | null;
  to_gap_seconds: number | null;
  trend: "narrowing" | "stable" | "widening" | null;
};

/** Afsluttet segment. Arbejdet og målingerne siger intet om årsagen til en ændring. */
export type ChaseEvidence8824 = {
  segment_index: number;
  from_km: number;
  to_km: number;
  turns: ValleyTurn8824[];
  gaps: ValleyGap8824[];
};

export type TimelineEvent = {
  km: number; // [0, distance_km], 2 decimaler
  type: KnownTimelineEventType | (string & {});
  params: Record<string, unknown>; // fog-gate (#1791): INGEN rå komponenter/vaegte/sandsynligheder
};

// ── Udfaldsklasser (ADDITIV udvidelse, #2582 — ejer-beslutning 6/9) ──────────
// "otl" (outside time limit) er en TREDJE udfaldsklasse ved siden af
// finished/abandoned, ikke en variant af nogen af dem: rytteren KOM i maal
// (i modsaetning til abandoned) men uden for tidsgraensen, saa han er ude af
// loebet alligevel. Klassement og flip-mapping skal kunne skelne de tre.
// Mekanikken bor i mechanics/timeLimit.ts (M15); reglen i klartekst staar i
// docs/RACE_ENGINE_RULES.md §2d.
//
// FLIP-KONTRAKT (til `feat/v4-flip-infrastructure` — fuld udgave med fil- og
// linjehenvisninger staar nederst i mechanics/timeLimit.ts):
//   1. `race_results` har INGEN status-kolonne. En OTL-rytter faar derfor
//      INGEN `result_type:'stage'`-raekke for etapen — hverken tid eller rank —
//      praecis som v3 haandterer en DNF (database/2026-07-12-race-v3-s4-
//      incidents.sql:13-16). Skriv ikke en halvtom raekke.
//   2. Markeringen skrives i `race_incidents` som `kind='time_limit'` med
//      `injury_days = null` (en tidsgraense er ikke en skade, jf.
//      RACE_ENGINE_RULES.md §2c). Kraever én idempotent migration der udvider
//      `race_incidents_kind_check`.
//   3. Etapeloeb: `outcome='abandon'` genbruges, saa `loadAbandonedRiderIds`
//      (backend/lib/raceIncidents.js:144) filtrerer rytteren ud af naeste
//      etapes startliste. Vaelges i stedet et nyt `outcome='otl'`, SKAL den
//      loader udvides — ellers starter han igen. FAELDE: kaldet i
//      raceRunner.js:2448 er gated paa `if (v3)`, saa den gren skal ogsaa
//      daekke v4, ellers stiller BAADE udgaaede og OTL-ryttere til start.
//   4. Klassementet: den manglende etaperaekke fjerner ham automatisk fra ALLE
//      klassementer via `raceClassifications.filterCompletedEntrants`
//      (backend/lib/raceClassifications.js:144). Ingen ny kolonne.
//   5. Endagsloeb: ingen naeste etape, intet klassement — konsekvensen er
//      punkt 1+2 alene, dvs. DNF.
export type StageResultStatus = "finished" | "abandoned" | "otl";

export type StageResult = {
  rider_id: string;
  rank: number;
  time_seconds: number;
  group_id: string;
  status: StageResultStatus;
  // #2944 (ADDITIVT, valgfrit — v4's incident-trappe). Skadedage fra et STYRT
  // paa denne etape. `null`/udeladt = ingen skade. Kun styrt kan saette feltet
  // (#4520, samme regel som v3's raceIncidents.rollIncidents): et mekanisk
  // uheld er ALDRIG skade. Feltet er VALGFRIT, saa flip-infrastrukturens
  // mapping (v4 -> race_incidents/rider_condition) kan tages i to skridt uden
  // at braekke paa en manglende noegle.
  injury_days?: number | null;
  // #5582 (ADDITIVT, valgfrit — ejer 23/9, UCI 2.6.032): rytteren laa uden for
  // tidsgraensen men blev GENINDSAT, enten af juryen efter et uheld ("jury")
  // eller som del af en reddet grupetto ("grupetto", §2d). Status forbliver
  // "finished". Straffen: han mister ALLE sine point i loebets point- og
  // bjergkonkurrence. Motoren nulstiller etapens egne point
  // (index.ts, `passage_totals`); flip-laget skal bruge markoeren til at se
  // bort fra hans point fra tidligere etaper. Udeladt = ikke genindsat.
  reinstated_by?: "jury" | "grupetto";
};

// ── #2944 incident-trappen (mechanics/incidents.ts) ──────────────────────────
// Ejer-beslutning 6/9 (LAAST): fire udfald, og KUN et styrt kan skade/udgaa.
//   let styrt       -> tidstab, koerer videre
//   haardt styrt    -> stort tidstab + skade i dage
//   alvorligt styrt -> udgaar (abandoned) + skadedage, SJAELDENT
//   mekanisk uheld  -> ALTID kun tidstab (aldrig abandoned, aldrig skade);
//                      en hjaelper taet paa giver hurtigere hjulskift
// #6938 (ADDITIVT, KUN s5_profiles_v3): "illness" = startede ikke (traethed/form, U1).
// "withdrawal" er historisk: motoren skriver den ikke laengere (#7713), men etaper der
// allerede er koert, staar stadig med den. Begge er altid udfaldet "abandoned", aldrig
// skade, aldrig tidstab.
export type IncidentKind = "crash" | "mechanical" | "illness" | "withdrawal";
export type IncidentSeverity = "light" | "hard" | "serious";
export type IncidentOutcome = "time_loss" | "protected_three_km_rule" | "abandoned";

/**
 * Én uheldshaendelse paa én etape. `severity` er `null` for mekaniske uheld
 * (arten har ingen alvorsakse — den kan pr. konstruktion kun koste tid).
 * `injury_days` er `null` for alt andet end hard/serious styrt.
 */
export type StageIncident = {
  rider_id: string;
  km: number;
  kind: IncidentKind;
  severity: IncidentSeverity | null;
  outcome: IncidentOutcome;
  time_loss_seconds: number | null;
  injury_days: number | null;
  helper_assist: boolean; // sand KUN for mekanisk uheld med hjaelper i samme gruppe
};

// Beslutning 18 (loebsdags-kontrakten, #3459) — traenings-/udviklingssystemet
// forbruger disse felter senere; kontrakten laases nu.
export type RiderLoad = {
  rider_id: string;
  wprime_depleted_j_norm: number; // samlet W'-taering, normaliseret
  seconds_over_cp: number;
  work_norm: number;
};

// Beslutning 20 (kompakte per-segment gruppe-snapshots).
export type GroupKind = "breakaway" | "peloton" | "chase" | "gruppetto" | "solo";

export type GroupSnapshotEntry = {
  group_id: string;
  kind: GroupKind;
  rider_ids: string[];
  gap_seconds: number; // til front
};

export type SegmentGroupSnapshot = {
  km: number; // segment-graense
  groups: GroupSnapshotEntry[];
};

// ── #2770/#2413 M9: passager (bjerg, indlagt spurt, maal) ────────────────────
// Ejer-beslutning 6/9 (LAAST): naar v4 koerer etapen er MOTORENS EGEN mekanik
// den eneste kilde til spurt-/bjergpoint og bonussekunder. Laget uden for
// motoren (backend/lib/racePassages.js) gates AF pr. motor, saa ingen rytter
// kan faa point to gange.
//
// Formen er BEVIDST identisk med racePassages.computePassages' output
// (kind/index/name/km/category + results[] med passage_rank/points/
// bonus_seconds): broen kan dermed levere v4's passager direkte til den
// UAENDREDE race_stage_passages/race_results-pipeline uden et
// oversaettelseslag der kan drive fra hinanden.
export type PassageKind = "kom" | "sprint" | "finish";

export type PassageResult = {
  rider_id: string;
  passage_rank: number; // 1-baseret placering ved DENNE passage
  points: number; // spurt-/bjergpoint (offentlig spilinformation, jf. §4)
  bonus_seconds: number; // GC-bonus; 0 naar passagen ikke giver bonus
};

export type StagePassage = {
  kind: PassageKind;
  index: number; // waypointets index inden for sin egen art (racePassages-konvention)
  name: string;
  km: number;
  category: ClimbCategory | null; // kun kom-passager
  results: PassageResult[];
  // #7855 (ADDITIVT og VALGFRIT, kun kontakten jersey_hunt_7855): ryttere der koerte efter netop denne passage
  // som etapeplanens opgave. Udeladt = ingen (som foer). Skrives ikke til race_stage_passages.
  hunters?: string[];
  // #7855 (ejer 12/11 valg C, kun kontakten): de af `hunters`, som opgaven fik til at koere med (de ville
  // ellers ikke have kaempet om passagen i deres gruppe). Traetheden laeser det (raceFatigue.stageWorkExposure).
  // Udeladt = ingen. Skrives ikke til race_stage_passages.
  hunt_work_7855?: string[];
};

/** Etapens samlede udbytte pr. rytter — spejler racePassages' `perRider`-map. */
export type RiderPassageTotals = {
  rider_id: string;
  sprint_points: number;
  kom_points: number;
  bonus_seconds: number;
};

export type StageOutput = {
  timeline: { timeline_version: 2; events: TimelineEvent[] };
  results: StageResult[];
  loads: RiderLoad[];
  groupSnapshots: SegmentGroupSnapshot[];
  // #2944 (ADDITIVT, valgfrit): den fulde uheldsprotokol for etapen, sorteret
  // paa (km, rider_id). `StageResult.injury_days` er en bekvemmeligheds-spejling
  // af den ENE noegle flip-mappingen skal bruge pr. rytter; DENNE liste baerer
  // art/alvor/udfald, dvs. praecis de kolonner v3's `race_incidents` har.
  incidents?: StageIncident[];
  // #2770/#2413 (ADDITIVT, valgfrit): etapens passager i km-orden, og det
  // samlede udbytte pr. rytter (sorteret paa rider_id). `passage_totals` er en
  // ren aggregering af `passages` — den findes fordi flip-laget skriver
  // PR. RYTTER (race_results.sprint_points/kom_points/bonus_seconds) mens
  // race_stage_passages skriver pr. passage.
  passages?: StagePassage[];
  passage_totals?: RiderPassageTotals[];
  // #7003 (ADDITIVT, valgfrit, KUN s5_profiles_v3 med en etapeplan): indsatsen etapens
  // traethed bagefter regnes paa for ryttere med en plan. Udeladt uden plan.
  stage_plan_load_efforts?: Record<string, EffortLevel>;
  // #6912 (ADDITIVT, valgfrit, KUN kontakten): km forrest for hold, der jager, med og uden ordre, som haendelserne
  // ikke skriver. Kun til traetheden dagen efter (raceFatigue.js); maa aldrig i loggen eller et svar, for den kan roebe en ordre.
  jag_front_km_6912?: Record<string, number>;
};

// ── EngineTuning (§4-5, default+konstanter i tuning.ts) ───────────────────────

// CP/W'-model (§5). Alle vaerdier normaliserede (0-1) — fog-gate: ingen fysiske watt.
export type PhysiologyTuning = {
  cpWeights: { tempo: number; endurance: number; climbSpec: number; tt: number };
  wprimeWeights: { punch: number; accel: number; sprint: number };
  rechargeRateBase: number; // basis-genopladningsrate pr. sekund under CP
  recoveryFloorFraction: number; // min. genopladnings-multiplikator ved recovery=0 (0.5 i §5-formlen)
};

export type DayformTuning = {
  sd: number; // gaussian sd, dagsform-komponent (symmetrisk om 0)
  jourSansPBase: number; // p(jour sans) ved neutral form
  jourSansFormLow: number; // form-graense (0-100) hvor jour-sans-p er hoejest
  jourSansFormHigh: number; // form-graense (0-100) hvor jour-sans-p er lavest
  jourSansPMultLowform: number; // multiplikator pa base ved form <= formLow
  jourSansPMultHighform: number; // multiplikator pa base ved form >= formHigh
  jourSansMagnitudeMin: number; // mindste kollaps-magnitude (normaliseret)
  jourSansMagnitudeMax: number; // stoerste kollaps-magnitude (normaliseret)
};

// Work-cost pr. position i gruppen (§4 punkt 1) — frontWorkFactor > draftFactor,
// flad/rolling har hoej laesrabat (lav draftFactor), climb lav rabat, descent midt.
export type WorkCostTuning = {
  frontWorkFactor: Record<SegmentKind, number>;
  draftFactor: Record<SegmentKind, number>;
  frontFraction: number; // andel af gruppen (stærkeste cp foerst) der regnes for "front" og betaler frontWorkFactor
};

// Segment-tempo (§4 punkt 1, "krav-tempo... afledes af segment-kind + stærkeste
// motorer i gruppen (kollektiv CP)"). Intern til segmentLoop.ts's hastigheds-/
// varighedsberegning — fog-gaten (#1791) gaelder KUN events[].params, ikke disse
// interne konstanter, saa km/t-tal her laekker aldrig til spilleren.
export type TerrainTuning = {
  baseDemand: Record<SegmentKind, number>; // normaliseret CP-demand en gruppe typisk holder paa dette terraen
  baseSpeedKmh: Record<SegmentKind, number>; // intern illustrativ basishastighed pr. terraen-type
  strengthSpeedGain: number; // hvor meget kollektiv gruppe-CP over/under baseDemand skalerer hastigheden
  speedMultiplierBounds: readonly [number, number]; // clamp paa hastigheds-multiplikatoren
};

export type GroupTuning = {
  mergeThresholdSeconds: number; // gap under hvilket grupper smelter sammen
  gapUpdateThresholdSeconds: number; // min. gap-delta foer et gap_update-event emitteres
};

// M2 (§4 punkt 3, klatre-selektion) + monotoni-implementeringen (§2 invariant 3).
export type SelectionTuning = {
  deficitWeight: number; // vaegt paa testet-evne-underskud i selektions-scoren
  energyDeficitWeight: number; // vaegt paa W'-underskud i selektions-scoren
  noiseSdBase: number; // stoej ~ N(0, sd * |deficit|) — skalerer magnitude, aldrig fortegn
  splitThreshold: number; // selektions-score-taerskel der udloeser et peloton_splits-event
};

// M3 (§4 punkt 3 / mor-spec §4 M3): descent attack-loft 10-20 s, T2-T3, risiko-koblet.
export type DescentTuning = {
  attackWindowSeconds: readonly [number, number]; // clamp [10, 20]
  minTechnicalityForAttack: 1 | 2 | 3; // T2-T3 (technicality >= denne)
  minAbilityGapForAttack: number; // stor descending-evne-forskel, 0-99-skala
  incidentRiskBase: number; // seedet styrt-risiko, let forhoejet ved angreb
  incidentRiskDescendingDampening: number; // daempning pr. descending-evne-enhed
};

// M4 (punch-finale, §4 punkt 4-slutning).
export type FinaleTuning = {
  demandVectorByFinaleType: Partial<Record<FinaleType, Partial<Record<AbilityKey, number>>>>;
};

// M9 (bonussekunder) — baeres i tuning fra F2 selvom mekanikken selv er F3-scope,
// saa taerskelbaandet er ét sted (#2413-kravet: bounded, bjerg dominerer stadig GC).
export type BonusSecondsTuning = {
  finishSeconds: readonly [number, number, number]; // 10/6/4
  intermediateSeconds: readonly [number, number, number]; // 3/2/1
};

export type EngineTuning = {
  physiology: PhysiologyTuning;
  dayform: DayformTuning;
  work: WorkCostTuning;
  terrain: TerrainTuning;
  groups: GroupTuning;
  selection: SelectionTuning;
  descent: DescentTuning;
  finale: FinaleTuning;
  bonusSeconds: BonusSecondsTuning;
};

// ── RNG-kontrakt (rng.ts implementerer; typerne bor her saa alle moduler,
// inkl. mekanik-hooks, kan type-referere uden at importere rng.ts's runtime) ──

export type RngFn = () => number; // uniform [0, 1)
export type RngForFn = (mechanic: string, riderId?: string) => RngFn;

// ── Intern simulations-tilstand (mor-spec §3.2) ───────────────────────────────

export type RiderStatus = "racing" | "finished" | "abandoned";

// #5578 (ADDITIVT, valgfrit): hvor en gruppe KOMMER FRA, uafhaengigt af dens
// art. `kind` alene kan ikke skelne dagens udbrud fra et nedkoerselsangreb:
// descent.ts giver et angreb med flere ryttere ud af en peloton arten
// "breakaway" (newGroupKind), og et merge kan give en indhentet udbrudsgruppe
// artens "peloton" mens den beholder udbruddets id. Udbrudsankeret
// (headToHeadAnchors.scoreBreakawayRates) laeser derfor oprindelsen:
//   "breakaway" = dagens udbrud (M5-formationen) og alt der splittes ud af det
//   "descent"   = et nedkoerselsangreb ud af en ikke-udbrudsgruppe
//   udeladt     = feltet (startgruppen og alt afledt af den)
// Feltet er INTERN simulations-tilstand: snapshots og resultater baerer det
// ikke, saa StageOutput (og de frosne golden fixtures) er uaendret.
export type GroupOrigin = "breakaway" | "descent";

export type RaceGroup = {
  id: string;
  kind: GroupKind;
  rider_ids: string[];
  gap_seconds: number; // til front (foerende gruppe / etapens spids)
  cohesion: number; // 0-1, fundament for brosten-kaos-hook (fuld M8 i F3)
  origin?: GroupOrigin; // #5578, se GroupOrigin
};

/**
 * #5582: et uheldsoffer paa JAGT TILBAGE bag foelgebilerne. "assisted" = en
 * holdkammerat/hjaelper var i hans gruppe, da uheldet skete, og venter paa ham.
 */
export type IncidentChaseMode = "alone" | "assisted";

export type RiderState = {
  /** Actual last traversal demand/capacity, only recorded by shared-time runs. */
  segment_pace?: Readonly<{ cp: number; demand: number }>;
  rider_id: string;
  group_id: string;
  cp: number; // afledt kritisk-effekt-taerskel, normaliseret (physiology.ts)
  wprimeMax: number; // afledt anaerob reserve-kapacitet, normaliseret
  wprime: number; // aktuel anaerob reserve, 0..wprimeMax
  dayform: number; // signeret dagsform-modifikator (physiology.ts, ±)
  seconds_over_cp: number; // kumuleret tid over CP (RiderLoad-output)
  work_norm: number; // kumuleret normaliseret arbejde (RiderLoad-output)
  incidents: number; // antal incident-events denne rytter har vaeret part i
  status: RiderStatus;
  time_seconds: number; // kumuleret loebstid ved seneste segment-graense
  // #6641/#7280 (ADDITIVT, kun den slukkede alt ud-pakke): sekunder vundet / knaek paa den afgoerende stigning.
  all_out_7280?: Readonly<{ gained: number; cracked: boolean }>;
  // M16 holdspil (#4246, ADDITIVT og VALGFRIT). Multiplikator paa rytterens
  // CP, akkumuleret af mechanics/teamPlay.ts henover segment-loopet:
  // < 1 = han har arbejdet for holdet, > 1 = han er blevet baaret af det.
  // `undefined` (og enhver startliste uden hold-id) betyder 1 = ingen effekt,
  // saa feltets blotte eksistens aendrer intet.
  //
  // HVORFOR CP OG IKKE W': W' genoplades hvert segment, og i et felt hvor
  // ingen ligger over CP (motorens normaltilstand siden #4604's relative
  // krav-tempo) er en W'-delta VISKET UD foer naeste segment overhovedet
  // laeser den. CP er den vedvarende akse — den styrer baade gruppens tempo
  // (segmentLoop.computeGroupTempo) og klatre-selektionen (M2's
  // testedDeficit), altsaa netop de to steder v3's holdspil ogsaa slaar
  // igennem. Maalt 6/9 ved wiringen: med W'-kanalen var udfaldet BIT-IDENTISK
  // med og uden hold.
  //
  // HVORFOR IKKE `dayform`: den er "dagsform" og rapporteres som saadan i
  // fortaellingen. At laane den til holdarbejde ville goere begge tal loegn.
  team_cp_factor?: number;
};

export type EngineState = {
  /** #6912 (KUN kontakten breakaway_hold_6912): hvem der holder afstanden, og hvem der er brugt. Udeladt = som foer. */
  breakaway_hold_6912?: import("./mechanics/breakawayHold6912.ts").HoldState6912;
  /** #6912 (KUN kontakten): km forrest for et hold, der jager, hvor haendelserne ikke skriver dem (mechanics/frontWork6912.ts). Udeladt = ingen. */
  jag_front_km_6912?: Readonly<Record<string, number>>;
  /** #6912 (KUN kontakten): jagten i sidste stykke, saa afslutningen kan sige, hvor feltet naaede udbruddet. Noeglen er udbruddets gruppe. */
  finish_catch_6912?: Readonly<Record<string, import("./mechanics/lateCatch6912.ts").CatchMoves6912>>;
  /** #6912 + #7884 (KUN kontakterne): rytterne, der har angrebet fra et valgt sted: i gang, eller hentet af feltet (mechanics/openAttacks6912.ts). */
  long_attacks_6912?: import("./mechanics/openAttacks6912.ts").LongAttacks6912;
  /** #6912 (KUN kontakten): kilometeren, hvor feltet naaede udbruddet i afslutningen. */
  finish_catch_km_6912?: Readonly<Record<string, number>>;
  /** #7236 (KUN kontakten queen_stage_gap_7236): topgabets loft greb paa denne etape. Udeladt = som foer. */
  queen_cap_7236?: true;
  /** #7645 (KUN kontakten hilly_selection_8799): km hver hjaelper har foert jagt eller forsvar i dalen. Udeladt = som foer. */
  valley_work_km_7645?: Readonly<Record<string, number>>;
  /** Cohort lineage is internal; it does not rename film groups. */
  shared_grupetto_groups?: Readonly<Record<string, true>>;
  km: number; // cursor, km allerede tilbagelagt
  groups: RaceGroup[];
  riders: Record<string, RiderState>;
  virtual_gc: Record<string, number>; // rider_id -> virtuel GC-deficit sekunder (F2: alle 0)
  // Placerings-raekkefolge i maal, saettes af finale-hooket (#4615). INTERN
  // simulations-tilstand — IKKE en del af §2's frosne StageOutput.
  //
  // HVORFOR (felt-sammenhaengs-ankeret, #4604/#4615): et massespurt-opgoer skal
  // give HELE den ankomne gruppe SAMME tid (gruppe-tids-princippet, mor-spec
  // §3.2) og samtidig en entydig placerings-raekkefolge. Uden dette felt kunne
  // raekkefolgen kun udtrykkes gennem tiden, saa finalen var noedt til at give
  // hver rytter sit eget tids-tier — hvilket satte felt-sammenhaengen paa flade
  // etaper til naesten nul. `index.ts` rangerer paa (tid, denne raekkefolge,
  // rider_id), saa lige tid stadig giver stabile, evne-ordnede placeringer.
  finish_order?: string[];
  // #2944: etapens uheldsprotokol, akkumuleret af `mechanics/incidents.ts`
  // henover segment-loopet. INTERN simulations-tilstand — den kopieres til
  // `StageOutput.incidents` af index.ts.
  //
  // HVORFOR STATE og ikke bare events: M10 skal haandhaeve v3's HAARDE LOFT
  // over antal uheld PR. ETAPE (raceIncidents.rollIncidents' INCIDENT_MAX_
  // FIELD_SHARE). Hooket kaldes pr. SEGMENT og kan derfor ikke se sine egne
  // tidligere kald uden en baerer. `RiderState.incidents`-taelleren duer ikke
  // som kilde: descent.ts og cobbles.ts hæver den ogsaa (deres egne, rene
  // informations-incidents), saa et loft afledt af den ville blive spist af
  // en anden mekanik.
  stage_incidents?: StageIncident[];
  // #2770/#2413 (M9): etapens passager, akkumuleret af `mechanics/
  // bonusSeconds.ts` henover segment-loopet. INTERN simulations-tilstand —
  // index.ts tilfoejer maal-passagen til slut, klemmer bonussekunderne under
  // per-rytter-loftet og kopierer listen til `StageOutput.passages`.
  //
  // HVORFOR STATE og ikke bare events: loftet (#2413, "GC-effekten er bounded")
  // gaelder rytterens SAMLEDE bonus over hele etapen — maal + alle indlagte
  // spurter. Hooket kaldes pr. segment og kan ikke se hverken sine egne
  // tidligere kald eller maalstregen uden en baerer.
  stage_passages?: StagePassage[];
  // #6369 (ADDITIVT, KUN s5_profiles_v1): hvor mange gange et nyt udbrud er
  // forsoegt efter en tidlig indhentning (breakaway.ts withS5Reformation).
  // Udeladt = 0. Ingen aeldre revision saetter eller laeser feltet.
  breakaway_reformations?: number;
  // #6369 (ADDITIVT, KUN s5_profiles_v1): rytterne i det seneste udbrud, saa
  // et nyt udbrud efter indhentningen kan udelukke dem.
  s5_last_break_rider_ids?: readonly string[];
  // #5582 (ADDITIVT, valgfrit): uheldsofre paa jagt tilbage bag foelgebilerne,
  // rider_id -> mode. Saettes af uheldets split (mechanics/incidents.ts og M3's
  // nedkoerselsstyrt i mechanics/descent.ts), kun ved et tidstab. INTERN
  // simulations-tilstand. PR. RYTTER og ikke pr. gruppe: to ofre der smelter
  // sammen, jager stadig, mens et offer der er smeltet ind i en gruppe uden
  // uheld er inde igen og slettes (mechanics/incidents.ts's
  // resolveIncidentChasers, kaldt fra segmentLoop.ts).
  incident_chasers?: Record<string, IncidentChaseMode>;
  // #5582 (ADDITIVT, valgfrit): den tid et uheldsoffer har tabt UD OVER det
  // lovede, mens han jagede (braendt ud paa en stigning), rider_id -> sekunder.
  // Laeses KUN af juryen (index.ts -> mechanics/timeLimit.ts): uheldets tid er
  // hele jagten, ikke kun hjulskiftet. INTERN; naar aldrig en event-param.
  incident_chase_loss?: Record<string, number>;
  // #5978 (ADDITIVT, valgfrit): holdenes GC-reaktion paa etapen, team_id ->
  // tilstand. Kun saat under orders_gc_v1 (mechanics/breakaway.ts). Baeres
  // gennem hele segment-loopet, saa arbejdet deles paa tvaers af start/stop.
  team_reactions?: Record<string, TeamReactionState>;
  // #6187 (ADDITIVT, valgfrit, KUN orders_gc_v3): hold der allerede har faaet
  // etapens ene "holdet foerer ikke, det har folk foran"-linje (breakaway.ts).
  own_rider_ahead_teams?: string[];
  // #6199/#6200 (ADDITIVT, valgfrit, KUN orders_gc_v3): hvad regrupperingen paa
  // en nedkoersel mod maal (mechanics/descent.ts) allerede har lukket, group_id
  // -> hullet ved toppen og det lukkede. finale.ts traekker det fra jagtens loft
  // paa samme segment, saa de to lag tilsammen aldrig lukker mere end loftet
  // (mechanics/timeModel.ts's finishDescentRemainingCapSeconds), og sletter feltet.
  finish_descent_regroup?: Record<string, { topGapSeconds: number; closedSeconds: number }>;
  // #6185 del 2 (ADDITIVT, valgfrit, KUN orders_gc_v3): udbrydere der er meldt sat af (mechanics/chaseGroup.ts).
  breakaway_dropped_ids?: string[];
  // #7003 (ADDITIVT, valgfrit, KUN s5_profiles_v3 + etapeplan): indsatsen i rytterens sidste led (juryen).
  stage_plan_efforts?: Record<string, EffortLevel>;
  // #7003: den haardeste indsats rytteren koerte i planen (etapens traethed bagefter).
  stage_plan_load_efforts?: Record<string, EffortLevel>;
};

// ── Mekanik-hooks (§8 byggeplan: Fase B plugger disse ind) ────────────────────
//
// Kontrakt: REN funktion, (state, ctx) -> nyt state + events (ingen mutation af
// input-state — determinisme-testene i index.test.ts og rng.test.ts forudsaetter
// dette; #4479: her stod en segmentLoop-testfil der ikke findes).
// F2 leverer default-implementeringer (climbSelection.ts/descent.ts/finale.ts's
// no-op-varianter) der ingenting goer: returnerer samme state, ingen events.

export type SegmentHookContext = {
  /** #8828: kun jagt frem til en passage inde på nedkørslen. Segmentets slutopgør venter. */
  intermediateDescent8828?: true;
  /** #8828: lokale beslutninger fra den udelte nedkørsel. Gemmes aldrig i løbet. */
  descentPlan8828?: import("./mechanics/descentFinale8828.ts").DescentPlan8828;
  /** Isolated time capability; never enables unrelated ordersGcV3 behavior. */
  sharedGroupTime?: Readonly<{
    entryGroups: readonly RaceGroup[];
    /** stage_incidents length at interval entry; later time losses are point delays. Absent = 0. */
    incidentCursor?: number;
    /** #6200: 3 = official_times_v3's time model (mechanics/timeModel.ts). Absent = official_times_v1/v2. */
    timeModelGeneration?: 3;
    /** #6464 (KUN official_times_v4): bjergets tidsgab i feltets egen evne-spredning. Absent = official_times_v3 and older. */
    mountainGapsV4?: true;
  }>;
  segment: Segment;
  segmentIndex: number;
  route: RouteV2;
  entrants: Readonly<Record<string, Entrant>>;
  tuning: EngineTuning;
  // Bundet til etapens seed OG til DETTE segment (#4886) — kald med
  // (mechanic, riderId?). segmentLoop pakker etapens stream ind i
  // `rng.ts`'s segmentRngFor før hvert hook-kald, så en mekanik der kaldes pr.
  // segment automatisk ruller nyt på hvert segment. En mekanik må derfor
  // ALDRIG selv lægge segment-indekset i mekanik-strengen: det ville dobbelt-
  // nøgle streamen (`incident:s3:s3`) uden at tilføje noget.
  rngFor: RngForFn;
  // Etape-stabil stream — IKKE segment-nøglet. Kun for mekanikker hvis
  // lodtrækning hører til et vejpunkt eller til målstregen og derfor ikke må
  // skifte hvis rutens segmentinddeling ændres (mechanics/bonusSeconds.ts's
  // passager, finale.ts's placerings-jitter). Bruges den til noget der kaldes
  // pr. segment, er #4886 tilbage — begrund altid valget på kaldstedet.
  rngForStage: RngForFn;
  // StageInput.orders raat videregivet (#4615). Hver mekanik parser sin egen
  // `kind` og ignorerer resten; en tom liste er den neutrale default (T4 i
  // tactics-orders-specen — kernen kraever ALDRIG ordrer).
  orders: readonly TeamOrder[];
  // #5914 (ADDITIVT og VALGFRIT): StageInput.jersey_leaders raat videregivet.
  // Kun M9's passager laeser det; udeladt = ingen troejefoerer.
  jerseyLeaders?: JerseyLeaders | null;
  // #5955 (ADDITIVT og VALGFRIT): StageInput.rules_revision normaliseret.
  // Udeladt = "legacy". #6084: under orders_gc_v2 ser hooksene "orders_gc_v1"
  // (v2 = hele v1-pakken) plus `mountainSelectionPhase` nedenfor.
  rulesRevision?: RulesRevision;
  // #6084 (ADDITIVT og VALGFRIT): kun sat under orders_gc_v2 paa en bjergprofil
  // (mechanics/mountainSelection.ts). Udeladt = selektionen er uaendret.
  mountainSelectionPhase?: "pre_final" | "final";
  // #6073 (ADDITIVT og VALGFRIT): kun sat under orders_gc_v2 paa rullende profil
  // (mechanics/rollingBreakaway.ts). Udeladt = lad-gaa-balancen er uaendret.
  rollingBreakawayV2?: true;
  // #6187 (ADDITIVT og VALGFRIT): kun sat under orders_gc_v3 (og senere).
  // Udeladt = holdene jagter som under orders_gc_v2 (mechanics/breakaway.ts).
  ordersGcV3?: true;
  // #6363 (ADDITIVT og VALGFRIT, s5_profiles_v1 og senere): S5-etapeprofilernes
  // motor (s5Profiles.ts). Udeladt = alle aeldre revisioner, byte-identiske.
  s5ProfilesV1?: true;
  // #6748 (ADDITIVT og VALGFRIT, s5_profiles_v2 og senere): udbrudsopfoelgningen. Udeladt = v1.
  s5ProfilesV2?: true;
  // #7236 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3 + StageInput.queen_stage_gap_7236, SLUKKET): topgabets loft. Udeladt = som foer.
  queenStageGap7236?: true;
  // #7640 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3 + StageInput.split_attack_cause_7640, SLUKKET): angrebets aarsag. Udeladt = som foer.
  splitAttackCause7640?: true;
  // s5_profiles_v3 er den aktuelle revision, saa de tre v3-tilvalg herunder er live.
  // #6804 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3): udbrudspakken trin 2 (breakawayV3_6804.ts). Udeladt = v2.
  // #6938 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3): v3-tilvalgene (styrt-udgang pr. terraen). Udeladt = v2.
  // #6937 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3): bjergpoint i favoritgruppen og lead-outens pris. Udeladt = v2.
  s5ProfilesV3?: true;
  // #6649 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3 + StageInput.day_form_6649): dagsformen med forklaring. Udeladt = som foer.
  dayForm6649?: true;
  // #6912 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3 + StageInput.breakaway_curve_6912): forspringskurven. Udeladt = som foer.
  breakawayCurve6912?: true;
  // #6912 (ADDITIVT og VALGFRIT, KUN StageInput.late_catch_6912): som ovenfor. Udeladt = som foer.
  lateCatch6912?: import("./mechanics/lateCatch6912.ts").LateCatchTuning;
  // #6912 (ADDITIVT og VALGFRIT, KUN StageInput.late_catch_6912 i seniorens endagsloeb i bjergene): udbruddets andel af snoren. Udeladt = som foer.
  oneDayLeash6912?: number;
  // #6912 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3 + StageInput.breakaway_hold_6912 paa bjerg): udbrudsreglerne. Udeladt = som foer.
  breakawayHold6912?: import("./mechanics/breakawayHold6912.ts").HoldParts6912;
  // #9895 (ADDITIVT og VALGFRIT, KUN finalen + StageInput.captain_bunch_sprint_9895): etapeplanernes opgave ved maalstregen. Udeladt = som foer.
  captainBunchSprint9895?: { tasks: Readonly<Record<string, import("../../stagePlan.ts").StagePlanTask>> };
  // #7730 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3 + StageInput.team_chase_7730): jagten afgoeres af de hold der jager. Udeladt = som foer.
  teamChase7730?: true;
  // #8189 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3 + StageInput.hilly_selection_8799): flad spurt paa kuperet/boelget efter dagens haardhed. Udeladt = som foer.
  hillyFinish8189?: true;
  // #7380 (ADDITIVT og VALGFRIT, KUN s5_profiles_v3 med en etapeplan): etapeplanens aktuelle opgave pr. rytter med plan,
  // som runtimen satte den ved segmentets start (stagePlanEngine.stagePlanCurrentTasks). Udeladt = ingen plan.
  stagePlanTasks?: Readonly<Record<string, import("../../stagePlan.ts").StagePlanTask>>;
  // #7855 (KUN kontakten jersey_hunt_7855): hver jaegers straekning (stagePlanEngine.stagePlanHuntWindows7855). Udeladt = ingen jaegere.
  // inBreakOnly (ejer 19/11): udbrudsleddets jagt efter skiftet gaelder kun i et udbrud (mechanics/jerseyHunt7855).
  stagePlanHuntWindows7855?: Readonly<Record<string, { fromKm: number; toKm: number; inBreakOnly?: boolean }>>;
  // #7855 (KUN kontakten): hver jaegers jagt-opgave i segmentet (stagePlanEngine.stagePlanHuntTasks7855), ogsaa
  // udbrudsleddets jagt (valg A). Udeladt = ingen jaegere.
  stagePlanHuntTasks7855?: Readonly<Record<string, import("../../stagePlan.ts").StagePlanTask>>;
  // #5978 (ADDITIVT og VALGFRIT, KUN orders_gc_v3): hjulsidderne ud fra tilstanden
  // ved segmentets start, samme saet som tempoet blev regnet paa (breakaway.ts).
  ownRidersOnWheel?: ReadonlyArray<{ team_id: string; group_id: string; rider_ids: string[]; protected_rider_id: string }>;
  // #5978 (ADDITIVT og VALGFRIT): StageInput.gc_context, KUN sat under
  // orders_gc_v1 (segmentLoop). Legacy-hooks ser aldrig feltet.
  gcContext?: GcContext | null;
};

export type SegmentHookResult = {
  state: EngineState;
  events: TimelineEvent[];
};

// M2: klatre-selektion. Kaldes paa climb-segmenter.
export type ClimbSelectionHook = (state: EngineState, ctx: SegmentHookContext) => SegmentHookResult;

// M3: nedkoersel v2 (monotoni-garanti + descent attack + risiko-koblet incident).
// Kaldes paa descent-segmenter.
export type DescentHook = (state: EngineState, ctx: SegmentHookContext) => SegmentHookResult;

// M4: punch-finale placerings-opgoer. Kaldes paa etapens sidste segment.
export type FinaleHook = (state: EngineState, ctx: SegmentHookContext) => SegmentHookResult;

// M5: udbrud v2 + holdordrer. Kaldes paa HVERT segment (ikke kind-gated):
// formation forsoeges paa foerste segment, jagt-fremdrift paa de oevrige.
export type BreakawayHook = (state: EngineState, ctx: SegmentHookContext) => SegmentHookResult;

// M10: incidents-trappen (#2944). Kaldes paa HVERT segment (ikke kind-gated) —
// et uheld er ambient og hoerer ikke til én terraen-type.
export type IncidentHook = (state: EngineState, ctx: SegmentHookContext) => SegmentHookResult;

// M8: brosten-/grus-sektorer. Kaldes paa cobbles-segmenter (grus-sektorer ER
// cobbles-segmenter, jf. CobblesSegment-kommentaren og RACE_ENGINE_RULES §2b:
// underlaget bor i profile_type, fysikken i segmentet).
export type CobblesHook = (state: EngineState, ctx: SegmentHookContext) => SegmentHookResult;

// M16: holdspil (#4246, ejer-scope: v3-paritet). Kaldes paa HVERT segment
// (ikke kind-gated) — holdarbejde er ambient, praecis som M10's uheld: en
// hjaelper traekker for sin kaptajn paa flad vej saavel som op ad bakke.
//
// M16 er et NYT nummer, ikke en post kataloget i RACE_ENGINE_RULES §2 allerede
// havde. Kataloget blev lukket 20/8 med M1-M14 og indeholder ingen holdspils-
// mekanik; ejer-beslutning 1 (5/9, §9) goer alligevel holdspillet til
// flip-minimum ("alt spillerne har i v3 i dag koblet ind i v4 ... holdspil med
// hold-id paa rytteren"). Nummeret er altsaa en ejer-besluttet scope-udvidelse
// paa praecis samme grundlag som M15 (tidsgraensen), ikke en PR-tilfoejelse.
export type TeamPlayHook = (state: EngineState, ctx: SegmentHookContext) => SegmentHookResult;

// M9: passager (bjergtoppe + indlagte spurter). Kaldes paa HVERT segment (ikke
// kind-gated): et sprint- eller kom-vejpunkt kan ligge paa et hvilket som helst
// terraen. Maal-passagen hoerer ikke til her — den kraever den endelige
// placeringsraekkefolge og bygges derfor af index.ts efter finalen.
export type PassagesHook = (state: EngineState, ctx: SegmentHookContext) => SegmentHookResult;

export type MechanicHooks = {
  climbSelection: ClimbSelectionHook;
  descent: DescentHook;
  finale: FinaleHook;
  breakaway: BreakawayHook;
  // VALGFRIT (#2944): et hook-saet uden `incidents` er stadig gyldigt og koerer
  // etapen helt uden uheld. Bevidst optional saa eksisterende konstruktioner af
  // MechanicHooks (tests, harness, adaptere) ikke braekker paa en ny paakraevet
  // noegle — segmentLoop.ts kalder den med `?.`-guard.
  incidents?: IncidentHook;
  // VALGFRI (#3855 M8-wiring): et hook-loest testkald skal stadig kunne bygge et
  // MechanicHooks-objekt uden at kende hver ny F3-mekanik. segmentLoop.ts falder
  // tilbage til sin egen no-op naar feltet mangler; index.ts's LIVE_MECHANIC_HOOKS
  // saetter det, og index.test.ts laaser at den gør det ("bygget" vs "koblet ind").
  cobbles?: CobblesHook;
  // VALGFRI (#4246 M16-wiring), samme begrundelse som `cobbles` ovenfor:
  // et hook-saet uden `teamPlay` koerer etapen helt uden holdspil (F2-adfaerd,
  // uaendret). segmentLoop.ts falder tilbage til sin egen no-op naar feltet
  // mangler; index.ts's LIVE_MECHANIC_HOOKS saetter det, og index.test.ts
  // laaser at den gør det.
  teamPlay?: TeamPlayHook;
  // VALGFRI (#2770/#2413 M9-wiring): samme mønster som `cobbles` ovenfor —
  // segmentLoop.ts falder tilbage til sin egen no-op naar feltet mangler.
  passages?: PassagesHook;
};
