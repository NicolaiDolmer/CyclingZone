// #9723 · Etapeprofilen i det øverste løb: løbssidens egen profil (StageProfileV2) med
// lodrette mærker for den forreste gruppe og feltet. Stederne kommer fra løbshistorien.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import StageProfileV2, { type ProfileGeometry } from "../stagePageV2/StageProfileV2.tsx";
import { elevationSeries, sortedClimbs, type StageProfile } from "../stagePageV2/stagePageV2Model.ts";
import type { LiveGroups } from "./raceCentreModel.ts";

const noClimb = () => {};

/** Hvert mærke har sin egen linje tekst, så to grupper tæt på hinanden aldrig støder sammen. */
function Marks({ geo, marks }: { geo: ProfileGeometry; marks: LiveGroups["marks"] }) {
  const { t } = useTranslation("races");
  return (
    <g data-race-centre-marks pointerEvents="none">
      {marks.map(({ name, km }, row) => {
        const peloton = name === "peloton";
        const x = Math.max(1, Math.min(geo.W - 1, geo.X(km)));
        // Feltets navn står bag feltet, så den forreste gruppes streg aldrig går gennem det.
        const right = x < (peloton ? 60 : geo.W * 0.7);
        const y = 14 + row * 15;
        const color = peloton ? "var(--text-1)" : "rgb(var(--accent-t))";
        return (
          <g key={name} data-mark={name}>
            <line x1={x} x2={x} y1={y - 10} y2={geo.bottom} stroke={color} strokeWidth={2} strokeDasharray={peloton ? "4 3" : undefined} />
            <circle cx={x} cy={geo.Y(geo.elevation(km))} r={5} fill={color} stroke="var(--bg-card)" strokeWidth={1.5} />
            <text x={x + (right ? 7 : -7)} y={y} textAnchor={right ? "start" : "end"} fontSize={12} fontWeight={700} fill="var(--text-1)" stroke="var(--bg-card)" strokeWidth={4} paintOrder="stroke" className="font-data">
              {peloton ? t("stagePageV2.story.group.peloton") : t(`raceCentre.v2.mark.${name}`)}
            </text>
          </g>
        );
      })}
    </g>
  );
}

export default function LeadProfile({ profile, progressKm = null, marks = [] }: {
  profile: StageProfile | null | undefined; progressKm?: number | null; marks?: LiveGroups["marks"];
}) {
  const series = useMemo(() => elevationSeries(profile), [profile]);
  const climbs = useMemo(() => sortedClimbs(profile), [profile]);
  if (profile === undefined) return <div aria-hidden="true" className="mt-5 h-[130px] sm:h-[170px]" />;
  if (!profile || !series) return null;
  return (
    // På touch er profilen kun et billede: ellers fanger den fingeren, når siden rulles.
    <div className="mt-5 pointer-coarse:pointer-events-none">
      <StageProfileV2 profile={profile} series={series} climbs={climbs} selectedClimb={null} onSelectClimb={noClimb} band
        progressKm={progressKm} overlay={marks.length ? (geo) => <Marks geo={geo} marks={marks} /> : undefined} />
    </div>
  );
}
