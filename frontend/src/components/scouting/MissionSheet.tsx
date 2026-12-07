// #9119 v2 + #9160 (ejer 7/12): "Start mission" aabner et ark i stedet for et
// fjerde kort paa siden. Er alle spejdere optaget, og er koeen taendt, bliver
// knappen "Add to queue": opgaven starter, naar en spejder er ledig, og
// rejsepengene betales foerst da. At laegge i koe er gratis.
import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button, Select } from "../ui";
import { TableSheet } from "../ui/TableTitleBar.tsx";
import TargetPoolCard from "./TargetPoolCard";
import { getCountryName, sortCountryCodesByName } from "../../lib/countryUtils";
import { ISO2_TO_IOC } from "../../lib/countryCodes";
import { RIDER_TYPE_KEYS } from "../../lib/riderTypeKeys";
import { missionReadyLabel } from "../../lib/scoutCountdown";

const COUNTRY_CODES = Object.keys(ISO2_TO_IOC);

type Result = { ok: boolean; error?: string } | null;
type Props = {
  open: boolean;
  onClose: () => void;
  onSubmit: (criteria: { scope: string; targetPool: string; value?: string }, opts: { queue: boolean }) => Promise<Result>;
  busy: boolean;
  atCapacity: boolean;
  queueEnabled: boolean;
  queueLength: number;
  queueMax: number;
  freeAt: string | null;
  missionCost: number;
  missionHours: number;
};

export default function MissionSheet({ open, onClose, onSubmit, busy, atCapacity, queueEnabled, queueLength, queueMax, freeAt, missionCost, missionHours }: Props) {
  const { t, i18n } = useTranslation("scouting");
  const { t: tTypes } = useTranslation("riderTypes");
  const countryCodes = useMemo(() => sortCountryCodesByName(COUNTRY_CODES, i18n.language), [i18n.language]);
  const [scope, setScope] = useState("u23");
  const [country, setCountry] = useState<string>(() => countryCodes[0] ?? "dk");
  const [riderType, setRiderType] = useState<string>(RIDER_TYPE_KEYS[0]);
  const [targetPool, setTargetPool] = useState("free_agents");
  const [result, setResult] = useState<Result>(null);
  // En gammel fejltekst maa ikke staa der, naar arket aabnes igen.
  useEffect(() => { if (open) setResult(null); }, [open]);

  const needsCountry = scope === "country" || scope === "nm";
  const needsType = scope === "type";
  const queueFull = queueLength >= queueMax;
  const willQueue = atCapacity && queueEnabled;
  const blocked = atCapacity && (!queueEnabled || queueFull);
  const freeLabel = freeAt ? missionReadyLabel(freeAt) : null;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (blocked) return;
    setResult(null);
    const criteria = needsCountry
      ? { scope, value: country, targetPool }
      : needsType ? { scope, value: riderType, targetPool } : { scope, targetPool };
    const r = await onSubmit(criteria, { queue: willQueue });
    setResult(r);
    if (r?.ok) onClose();
  };

  let note: string;
  if (!atCapacity) note = t("v2.sheet.free", { cost: missionCost });
  // Uden koe (#9160 slukket) kan intet laegges i koe: lov aldrig, at opgaven starter senere.
  else if (!queueEnabled) note = t("v2.sheet.busyNoQueue");
  else if (queueEnabled && queueFull) note = t("v2.sheet.queueFull", { max: queueMax });
  else if (freeLabel && (freeLabel.state === "today" || freeLabel.state === "tomorrow")) note = t("v2.sheet.busyQueue", { time: freeLabel.time, cost: missionCost });
  else note = t("v2.sheet.busyQueueNoTime", { cost: missionCost });

  return (
    <TableSheet
      open={open}
      onClose={onClose}
      title={t("v2.sheet.title")}
      closeLabel={t("v2.sheet.close")}
      footer={(
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={onClose}>{t("v2.sheet.notNow")}</Button>
          <Button variant="primary" size="sm" loading={busy} disabled={blocked} onClick={() => { void submit(); }}>
            {t(willQueue ? "v2.sheet.addToQueue" : "v2.sheet.start")}
          </Button>
        </div>
      )}
    >
      <form onSubmit={submit} data-testid="mission-sheet">
        <p className="text-cz-2 text-2xs mt-0 mb-2.5">{t("mission.form.subtitle")}</p>
        <div role="radiogroup" aria-label={t("mission.form.targetPoolLabel")} className="flex gap-2 flex-wrap mb-3">
          <TargetPoolCard
            id="sheet-pool-free-agents" name="sheetTargetPool" compact
            title={t("mission.form.pool.freeAgents.title")}
            subtitle={t("mission.form.pool.freeAgents.subtitle")}
            recommended recommendedLabel={t("mission.form.recommended")}
            selected={targetPool === "free_agents"} onSelect={() => setTargetPool("free_agents")}
          />
          <TargetPoolCard
            id="sheet-pool-other-teams" name="sheetTargetPool" compact
            title={t("mission.form.pool.otherTeams.title")}
            subtitle={t("mission.form.pool.otherTeams.subtitle")}
            selected={targetPool === "other_teams"} onSelect={() => setTargetPool("other_teams")}
          />
        </div>
        <label className="block text-cz-2 text-2xs mb-1" htmlFor="sheet-scope">{t("mission.form.scopeLabel")}</label>
        <Select id="sheet-scope" value={scope} onChange={(e: { target: { value: string } }) => setScope(e.target.value)}>
          <option value="u23">{t("mission.scope.u23")}</option>
          <option value="country">{t("mission.scope.country")}</option>
          <option value="nm">{t("mission.scope.nm")}</option>
          <option value="type">{t("mission.scope.type")}</option>
        </Select>
        {needsCountry && (
          <div className="mt-2.5">
            <label className="block text-cz-2 text-2xs mb-1" htmlFor="sheet-country">{t("mission.form.countryLabel")}</label>
            <Select id="sheet-country" value={country} onChange={(e: { target: { value: string } }) => setCountry(e.target.value)}>
              {countryCodes.map((code: string) => <option key={code} value={code}>{getCountryName(code, i18n.language)}</option>)}
            </Select>
          </div>
        )}
        {needsType && (
          <div className="mt-2.5">
            <label className="block text-cz-2 text-2xs mb-1" htmlFor="sheet-type">{t("mission.form.typeLabel")}</label>
            <Select id="sheet-type" value={riderType} onChange={(e: { target: { value: string } }) => setRiderType(e.target.value)}>
              {RIDER_TYPE_KEYS.map((key: string) => <option key={key} value={key}>{tTypes(`types.${key}`)}</option>)}
            </Select>
          </div>
        )}
        <p className="text-cz-2 text-[12.5px] mt-3 mb-0 tabular-nums" role="status">{note}</p>
        <p className="text-cz-3 text-2xs mt-1 mb-0">{t("v2.sheet.timing", { hours: missionHours })}</p>
        <p className="text-cz-3 text-2xs mt-2 mb-0">{t("mission.form.existenceGuarantee")}</p>
        {result && !result.ok && (
          <p className="text-cz-warning text-[12px] mt-2 mb-0">{t(`error.${result.error}`, { defaultValue: t("error.failed") })}</p>
        )}
      </form>
    </TableSheet>
  );
}
