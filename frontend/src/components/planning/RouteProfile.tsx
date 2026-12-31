// #7535 · Ruteprofilen i planlaegningssiden, som wireframet (ejervalg 16/11, punkt 4 D): én etape-linje
// (pile, "Etape 1 af 5", etapens type, km og hoejdemeter, prikker og "Skjul profil") og derunder ÉN stor
// profil. Profilen er loebssidens egen tegning: etape-fanens StageProfileV2 med hoejdeakse og navngivne
// stigninger, naar etapen har en hoejdeserie; ellers loebssidens kompakte kort. Ingen ny tegning.
// Aabner altid paa etape 1. "Skjul profil" folder den til etape-linjen, og valget huskes af siden for alle
// loeb (ogsaa naeste gang siden aabnes).
//
// #8419 punkt 8 (ejer 26/11, "should be available everywhere theres a stage profile"): under profilen staar
// loebssidens finaledetaljer: terraen, afslutning og den valgte stigning (laengde, stigningsprocent og km
// til maal), med loebssidens egne tekster. Den sidste stigning er valgt som paa loebssiden; et klik paa en
// anden stigning i profilen viser dens tal. I et etapeloeb foelger profilen Match-vaelgerens etape.
// #9245 (ejer 7/12): terraen og afslutning er etapens, ikke stigningens, saa de staar i etape-linjen ved
// km og hoejdemeter; under stigningens navn staar kun stigningens egne tal.
//
// #8857: under finaledetaljerne staar alle etapens stigninger (StageClimbList, genbrugelig under enhver
// etapeprofil); et klik paa en raekke vaelger stigningen paa profilen og omvendt.
//
// #8419 (ejer 23/12): paa computerens fane Trup staar stigningernes tal ikke under profilen (showClimbs), saa
// rytterne staar lige under den. De findes stadig under Taktik, og laengde og stigning staar paa selve profilen.
//
// #8609: etapens brostens- og grussektorer staar under stigningerne (StageSectorList) med fuld tekst;
// profilen tegner dem i forvejen (StageProfileV2), og et klik paa en sektor rammer den ind paa profilen.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ChevronDownIcon,
  SkeletonLines,
  StageProfileCard,
  LegacyStageProfileCard,
  TerrainTypeGlyph,
  hasRouteData,
  STEP_ARROW,
} from "./primitives.ts";
import StageProfileV2, { GradientLegend } from "../race/stagePageV2/StageProfileV2.tsx";
import { v6RoutePoints } from "../race/v6/v6RouteModel.ts";
import StageClimbList from "./StageClimbList.tsx"; // #8857
import StageSectorList, { SectorHighlight } from "./StageSectorList.tsx"; // #8609
import { sectorRows } from "./stageSectorRows.ts";
import { climbDetail, elevationSeries, sortedClimbs, type Climb, type ElevationSeries, type StageProfile } from "../race/stagePageV2/stagePageV2Model.ts";
import { finaleLabelKey } from "../../lib/stageProfileConfig.js";
import { formatNumber } from "../../lib/intl.js";

interface StageProfileRow {
  stage_number?: number | null;
  profile_type?: string | null;
  finale_type?: string | null;
  distance_km?: number | null;
  elevation_gain_m?: number | null;
  [key: string]: unknown;
}

const one = (v: number) => formatNumber(Math.round(v * 10) / 10, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/**
 * Stigningens egne tal under profilen (punkt 8): den valgte stignings laengde, stigningsprocent og km
 * til maal. #9245 (ejer 7/12): etapens terraen og afslutning staar ikke her (de laestes som stigningens
 * egne), men i etape-linjen ved km og hoejdemeter. Loebssidens egne tekster, ingen ny tegning.
 */
function ClimbFacts({ profile, series, climb }: { profile: StageProfile; series: ElevationSeries | null; climb: Climb | null }) {
  const { t } = useTranslation("races");
  const detail = climb ? climbDetail(profile, series, climb) : null;
  if (!climb || !detail) return null;
  const facts: Array<[string, ReactNode]> = [
    [t("stagePageV2.climbs.length"), `${one(Number(climb.length_km))} km`],
    [t("stagePageV2.climbs.average"), `${one(Number(climb.avg_gradient))} %`],
    [t("stagePageV2.climbs.toFinish"), `${formatNumber(detail.kmToGo)} km`],
  ];
  return (
    <div className="mt-2.5" data-testid="planning-finale-facts">
      {climb.name && <p className="mb-1.5 text-xs font-semibold text-cz-1">{climb.name}</p>}
      <dl className="flex flex-wrap gap-2">
        {facts.map(([label, value]) => (
          <div key={label} className="flex min-w-24 flex-col rounded-cz border border-cz-border px-2.5 py-1.5">
            <dt className="text-2xs text-cz-3">{label}</dt>
            <dd className="m-0 font-data text-[13px] font-semibold tabular-nums text-cz-1">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * #9245: etapens tal i etape-linjen: km, hoejdemeter, terraen (ikon + navn) og afslutning, adskilt af
 * midterprikker. Paa telefonen staar de paa deres egen linje under pile og prikker.
 */
function StageMeta({ profile, className }: { profile: StageProfileRow | null; className: string }) {
  const { t } = useTranslation("planning");
  const { t: tr } = useTranslation("races");
  if (!profile) return null;
  const km = Number(profile.distance_km);
  const gain = Number(profile.elevation_gain_m);
  // Alle tre slags tidskoersel har afslutningen solo_tt, ogsaa en holdtidskoersel; terraennavnet siger, hvilken det er.
  const finaleKey = profile.finale_type === "solo_tt" ? null : (finaleLabelKey(profile.finale_type ?? null) as string | null);
  const parts: Array<[string, ReactNode]> = [];
  if (Number.isFinite(km) && km > 0) parts.push(["km", t("profile.km", { km: formatNumber(Math.round(km)) })]);
  if (Number.isFinite(gain) && gain > 0) parts.push(["gain", t("profile.gain", { gain: formatNumber(Math.round(gain)) })]);
  if (profile.profile_type) {
    parts.push(["terrain", <TerrainTypeGlyph key="terrain" profileType={profile.profile_type} size={14} showLabel labelClassName="text-cz-2" className="gap-1" />]);
  }
  if (finaleKey) parts.push(["finish", <span key="finish" className="text-cz-2">{tr(`detail.${finaleKey}`)}</span>]);
  if (!parts.length) return null;
  return (
    <span className={`min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 font-data text-xs tabular-nums text-cz-3 ${className}`} data-testid="planning-stage-meta">
      {parts.map(([key, value], i) => (
        <span key={key} className="inline-flex items-center gap-1.5 whitespace-nowrap">
          {i > 0 && <span aria-hidden="true">·</span>}
          {value}
        </span>
      ))}
    </span>
  );
}

function IntermediateSprints({ profile }: { profile: StageProfile }) {
  const { t } = useTranslation("races");
  const { sprints } = v6RoutePoints(profile);
  if (!sprints.length) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-cz-2" aria-label={t("stagePageV2.story.splits.sprint")}>
      {sprints.map(({ km, number }) => (
        <li key={number} data-route-waypoint="sprint" data-km={km} className="font-data tabular-nums">
          {t("stagePageV2.profile.sprint", { km: formatNumber(Math.round(km)) })}
        </li>
      ))}
    </ul>
  );
}

/** Den store profil for én etape (etape-fanens tegning), med den sidste stigning valgt som dér. */
function BigProfile({ profile, tactics, showClimbs }: { profile: StageProfile; tactics: boolean; showClimbs: boolean }) {
  const series = useMemo(() => elevationSeries(profile), [profile]);
  const climbs = useMemo(() => sortedClimbs(profile), [profile]);
  const [selectedClimb, setSelectedClimb] = useState(() => Math.max(0, climbs.length - 1));
  useEffect(() => setSelectedClimb(Math.max(0, climbs.length - 1)), [climbs]);
  const sectors = useMemo(() => sectorRows(profile), [profile]);
  const [selectedSector, setSelectedSector] = useState<number | null>(null);
  const points = useMemo(() => v6RoutePoints(profile), [profile]);
  const { t } = useTranslation("races");
  if (!series) return null;
  const finalKmFrom = tactics ? points.finalKmFrom : null;
  const index = Math.min(selectedClimb, Math.max(0, climbs.length - 1));
  const sectorRow = selectedSector != null ? sectors[selectedSector] ?? null : null;
  return (
    <div data-testid="planning-big-profile">
      <StageProfileV2
        profile={profile}
        series={series}
        climbs={climbs}
        selectedClimb={index}
        onSelectClimb={setSelectedClimb}
        overlay={sectorRow || finalKmFrom != null ? (geo) => (
          <>
            {finalKmFrom != null && (
              // Etapeplanens "sidste 10 km" under aksen, som paa loebssidens Taktik.
              <rect data-route-final-km aria-hidden="true" x={geo.X(finalKmFrom)} y={geo.bottom + 13} width={Math.max(1, geo.X(points.finishKm) - geo.X(finalKmFrom))} height={2} fill="var(--text-2)" />
            )}
            {sectorRow && <SectorHighlight geo={geo} row={sectorRow} />}
          </>
        ) : undefined}
      />
      <div className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 [&>div]:contents" data-testid="planning-profile-legend">
        <GradientLegend profile={profile} />
        {finalKmFrom != null && (
          <span className="inline-flex items-center gap-1.5 font-data text-2xs text-cz-2">
            <span className="inline-block h-0.5 w-4 bg-[var(--text-2)]" aria-hidden="true" />
            {t("stagePlan.from.final_km")}
          </span>
        )}
      </div>
      {tactics && <IntermediateSprints profile={profile} />}
      {showClimbs && (
        <>
          <ClimbFacts profile={profile} series={series} climb={climbs[index] ?? null} />
          <StageClimbList profile={profile} series={series} climbs={climbs} selected={index} onSelect={setSelectedClimb} />
        </>
      )}
      <StageSectorList rows={sectors} selected={selectedSector} onSelect={setSelectedSector} />
    </div>
  );
}

export default function RouteProfile({
  raceId,
  profiles,
  loading,
  hidden,
  onToggleHidden,
  hasClassifications,
  tactics = false,
  showClimbs = true,
  index: controlledIndex,
  onIndex,
}: {
  raceId: string;
  profiles: StageProfileRow[];
  loading: boolean;
  hidden: boolean;
  onToggleHidden: () => void;
  hasClassifications: boolean;
  tactics?: boolean;
  /** Stigningernes tal og tabel under profilen. */
  showClimbs?: boolean;
  /** Den viste etape (0-baseret), naar fladen selv styrer den (Taktik foelger profilens etape). */
  index?: number;
  onIndex?: (index: number) => void;
}) {
  const { t } = useTranslation("planning");
  const [ownIndex, setOwnIndex] = useState(0);
  useEffect(() => setOwnIndex(0), [raceId]); // altid etape 1 ved nyt loeb
  const index = controlledIndex ?? ownIndex;
  const setIndex = (next: number) => (onIndex ? onIndex(next) : setOwnIndex(next));

  const total = profiles.length;
  const multi = total > 1;
  const safe = Math.min(index, Math.max(0, total - 1));
  const profile = profiles[safe] ?? null;
  const big = !!profile && hasRouteData(profile) && elevationSeries(profile as StageProfile) != null;

  const arrow = (dir: -1 | 1) => (
    <Button
      variant="secondary"
      size="sm"
      onClick={() => setIndex(dir < 0 ? Math.max(0, safe - 1) : Math.min(total - 1, safe + 1))}
      disabled={dir < 0 ? safe === 0 : safe === total - 1}
      className={STEP_ARROW}
      aria-label={dir < 0 ? t("profile.prevStage") : t("profile.nextStage")}
      iconLeft={dir < 0 ? <ChevronLeftIcon size={14} aria-hidden="true" /> : <ChevronRightIcon size={14} aria-hidden="true" />}
    />
  );

  return (
    <section aria-label={t("profile.title")} data-testid="planning-route-profile" className="border-b border-cz-border">
      {/* Etape-linjen (wireframet): pil, etape og dens tal til venstre; prikker, pil og "Skjul profil" til hoejre. */}
      {/* Panelets egen bredde afgoer, om tallene faar deres egen linje: ved siden af menuen og loebslisten er det smalt. */}
      <div className="@container">
      <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-1.5 px-3.5 @md:gap-x-3 py-2 @2xl:flex-nowrap" data-testid="planning-stage-line">
        <div className="flex min-w-0 items-center gap-2">
          {multi && arrow(-1)}
          {/* #8419: den laengste tekst ("21 af 21") holder pladsen, saa pilene ikke flytter sig fra etape 9 til 10. */}
          <b
            data-widest={multi ? t("profile.stageOf", { n: total, total }) : undefined}
            className="whitespace-nowrap font-data text-xs font-semibold tabular-nums text-cz-1 after:invisible after:block after:h-0 after:overflow-hidden after:content-[attr(data-widest)]"
          >
            {multi ? t("profile.stageOf", { n: safe + 1, total }) : t("profile.oneDay")}
          </b>
          <StageMeta profile={profile} className="hidden @2xl:inline-flex" />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {multi && total <= 12 && (
            <div className="hidden gap-1 sm:flex" role="group" aria-label={t("profile.stages")}>
              {profiles.map((p, i) => (
                <button
                  key={p.stage_number ?? i}
                  type="button"
                  onClick={() => setIndex(i)}
                  aria-label={t("profile.showStage", { n: i + 1 })}
                  aria-current={i === safe ? "step" : undefined}
                  className="flex h-6 w-3 items-center justify-center sm:h-4"
                >
                  <span className={`block h-2 w-2 ${i === safe ? "bg-cz-accent-t" : "bg-cz-3/40"}`} />
                </button>
              ))}
            </div>
          )}
          {multi && arrow(1)}
          <Button
            variant="ghost"
            size="sm"
            onClick={onToggleHidden}
            aria-expanded={!hidden}
            data-testid="planning-profile-toggle"
            iconLeft={hidden ? <ChevronDownIcon size={14} aria-hidden="true" /> : <ChevronUpIcon size={14} aria-hidden="true" />}
          >
            {hidden ? t("profile.show") : t("profile.hide")}
          </Button>
        </div>
        {/* #9245: paa telefonen og i et smalt panel staar etapens tal paa egen linje, saa pile og prikker bliver paa samme linje. */}
        <StageMeta profile={profile} className="flex w-full @2xl:hidden" />
      </div>
      </div>

      {!hidden && (
        <div className="px-3.5 pb-3.5">
          {loading ? (
            <SkeletonLines lines={3} />
          ) : !profile ? (
            <p className="text-[13px] text-cz-2">{t("profile.unavailable")}</p>
          ) : big ? (
            <BigProfile key={`${raceId}-${safe}`} profile={profile as StageProfile} tactics={tactics} showClimbs={showClimbs} />
          ) : hasRouteData(profile) ? (
            <>
              <StageProfileCard
                profile={profile}
                stageLabel={multi ? t("profile.stageOf", { n: safe + 1, total }) : t("profile.oneDay")}
                tier="compact"
                asCard={false}
                hasClassifications={hasClassifications && !tactics}
              />
              {tactics && <IntermediateSprints profile={profile as StageProfile} />}
              {showClimbs && (
                <>
                  <ClimbFacts profile={profile as StageProfile} series={null} climb={sortedClimbs(profile as StageProfile).at(-1) ?? null} />
                  <StageClimbList profile={profile as StageProfile} climbs={sortedClimbs(profile as StageProfile)} />
                </>
              )}
              <StageSectorList rows={sectorRows(profile as StageProfile)} />
            </>
          ) : (
            <LegacyStageProfileCard profile={profile} stageLabel={t("profile.stageOf", { n: safe + 1, total })} />
          )}
        </div>
      )}
    </section>
  );
}
