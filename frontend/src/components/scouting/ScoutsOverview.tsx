// #9119 v2 (ejer 7/12: "Må ikke blive dårligere"): spejderne med navn, rating og
// hvor mange opgaver hver kører, som kortet "Your scouts" på den gamle side.
// Navnet linker til spejderens profil (afløser den gamle "View profile"-knap).
// Står under opgavetabellen i én tæt blok i stedet for et kort (#9447, TASTE P21).
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

type Scout = {
  id?: string | null;
  name?: string | null;
  overall?: number | null;
  isDefault?: boolean;
  capacity?: number | null;
  activeCount?: number | null;
};

type Props = {
  scout: Scout | null | undefined;
  scouts: Scout[] | null | undefined;
  perStaff: boolean;
  capacity: number;
  running: number;
  queued: number;
  queueEnabled: boolean;
  queueMax: number;
};

export default function ScoutsOverview({ scout, scouts, perStaff, capacity, running, queued, queueEnabled, queueMax }: Props) {
  const { t } = useTranslation("scouting");
  const hired = perStaff ? (scouts ?? []).filter((s) => s.isDefault === false) : [];
  const isDefault = hired.length === 0 && scout?.isDefault !== false;
  const list: Scout[] = hired.length > 0
    ? hired
    : [{ ...(scout ?? {}), activeCount: running, capacity }];
  // #9447 (ejer 17/12, valg 2B): reglen om kapacitet (1 eller 2 opgaver, chefspejder omkring 80)
  // står i Hjælp på alle fem sprog og ikke som forklaringslinje her (TASTE P9). Tekstnøglerne
  // capacityHintPerStaff/capacityHintLocked bliver, så længe den gamle side bruger dem.

  return (
    <div className="mb-3 text-[12.5px]" data-testid="scouting-summary">
      <ul className="list-none p-0 m-0 flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:gap-x-8">
        {list.map((s, i) => (
          <li key={s.id ?? `scout-${i}`} className="flex items-baseline gap-x-2 flex-wrap tabular-nums">
            {isDefault || !s.id ? (
              <span className="text-cz-1 font-medium">{isDefault ? t("scoutCard.defaultTitle") : s.name}</span>
            ) : (
              <Link to={`/staff/${s.id}`} className="text-cz-1 font-medium hover:text-cz-accent-t transition-colors">{s.name}</Link>
            )}
            <span className="text-cz-2">{t("scoutCard.ratingLabel")} {s.overall ?? 40}</span>
            <span className="text-cz-3" aria-hidden="true">·</span>
            <span className="text-cz-2">{t("scoutCard.scoutLoad", { active: s.activeCount ?? 0, capacity: s.capacity ?? 1 })}</span>
          </li>
        ))}
      </ul>
      <p className="text-cz-3 text-2xs mt-1.5 mb-0 tabular-nums">
        {t("scoutCard.capacityLabel", { capacity })}
        {queueEnabled && queued > 0 && <> · {t("v2.summaryQueue", { queued, max: queueMax })}</>}
        {isDefault && (
          <>{" · "}<Link to="/klub?staff=scouting" className="text-cz-accent-t underline underline-offset-2">{t("v2.hire")}</Link></>
        )}
      </p>
    </div>
  );
}
