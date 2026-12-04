import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { supabase } from "../lib/supabase";
import { apiFetch } from "../lib/apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej
import { formatNumber } from "../lib/intl";
import { deriveBoardSponsorEffect } from "../lib/sponsorPayments";
import Button from "./ui/Button.jsx";
import ErrorState from "./ui/ErrorState.jsx";
import { SkeletonLines } from "./ui/Skeleton.jsx";
import { CoinIcon, FlagIcon, PodiumIcon, TrophyIcon } from "./ui/icons/index.jsx";

const API = import.meta.env.VITE_API_URL;

// #1663/#2948 · Read-only sponsorkontrakt-panel paa Finance-fanen. Forhandlingen
// sker paa Sponsors-siden (#4265) — her vises den aktive kontrakt, dens
// bonusklausuler og hvad aftalen faktisk har indbragt (earnings pr. kilde).
// Henter selv sine data; cleanup via alive-flag.
// #4265: sponsornavnet er indgangen til den fulde flade — ét link, ingen ny CTA.
/** @param {{ label: any, value: any, tone?: string | null }} props */
function Row({ label, value, tone = null }) {
  const valueTone = tone === "success" ? "text-cz-success" : tone === "danger" ? "text-cz-danger" : "text-cz-1";
  return (
    <div className="flex items-center justify-between py-1.5 border-b border-cz-border last:border-0">
      <p className="text-cz-2 text-xs">{label}</p>
      <p className={`font-mono text-sm ${valueTone}`}>{value}</p>
    </div>
  );
}

const CLAUSE_ICONS = {
  signing: CoinIcon,
  stage_win: TrophyIcon,
  podium: PodiumIcon,
  season_objective: FlagIcon,
};

export default function SponsorContractPanel() {
  const { t } = useTranslation("sponsor");
  const [contract, setContract] = useState(/** @type {any} */ (null));
  const [earnings, setEarnings] = useState(/** @type {any} */ (null));
  // #7928 W1: bestyrelsens tillaeg paa denne saesons sponsorudbetaling.
  const [boardEffect, setBoardEffect] = useState(/** @type {ReturnType<typeof deriveBoardSponsorEffect>} */ (null));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const retry = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      setError(false);
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const res = await apiFetch(`${API}/api/sponsor/contract`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        // #5242: dækker også limited (429-vindue), unauthorized og networkError
        // (status 0) — alle tre ender i den eksisterende ErrorState nedenfor,
        // præcis som den kastede fetch-fejl gjorde før.
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = /** @type {any} */ (res.data ?? {});
        if (alive) {
          setContract(body.contract ?? null);
          setEarnings(body.earnings ?? null);
          setBoardEffect(deriveBoardSponsorEffect(body.season?.transactions ?? []));
        }
      } catch (e) {
        console.error("SponsorContractPanel load failed", e);
        if (alive) setError(true);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [reloadKey]);

  if (loading) {
    return (
      <div className="bg-cz-card border border-cz-border rounded-cz p-5" role="status" aria-label={t("contract.loading")}>
        <SkeletonLines lines={4} />
      </div>
    );
  }

  if (error) {
    return (
      <ErrorState
        title={t("contract.errorTitle")}
        description={t("contract.error")}
        action={
          <Button variant="secondary" size="sm" onClick={retry}>
            {t("contract.retry")}
          </Button>
        }
      />
    );
  }

  const clauses = (contract?.bonus_clauses || []).filter((c) => c.type !== "results_cap");
  const cap = (contract?.bonus_clauses || []).find((c) => c.type === "results_cap");

  return (
    <div className="bg-cz-card border border-cz-border rounded-cz p-5">
      <h2 className="text-cz-1 font-semibold text-sm mb-3">{t("contract.title")}</h2>
      {!contract ? (
        <p className="text-cz-3 text-sm">{t("contract.none")}</p>
      ) : (
        <>
          <div className="mb-3">
            <p className="text-cz-3 text-xs uppercase tracking-wider mb-1">{t("contract.sponsorName")}</p>
            <Link
              to="/sponsors"
              className="text-cz-accent-t font-data text-[18px] font-[650] leading-tight hover:underline"
            >
              {contract.sponsor_name}
            </Link>
            {contract.variant && (
              <p className="text-cz-3 text-xs mt-1">
                {t(`variant.${contract.variant}`, { defaultValue: "" })}
              </p>
            )}
          </div>
          {boardEffect ? (
            <>
              <Row
                label={t("page.deal.contractGuarantee")}
                value={`${formatNumber(boardEffect.contractBase)} CZ$`}
              />
              <Row
                label={t(boardEffect.bonus > 0 ? "page.deal.boardBonus" : "page.deal.boardCut", { pct: Math.abs(boardEffect.pct) })}
                value={`${boardEffect.bonus > 0 ? "+" : "-"}${formatNumber(Math.abs(boardEffect.bonus))} CZ$`}
                tone={boardEffect.bonus > 0 ? "success" : "danger"}
              />
              <Row
                label={t("page.deal.paidAtSeasonStart")}
                value={`${formatNumber(boardEffect.paid)} CZ$`}
              />
            </>
          ) : (
            <Row
              label={t("field.guaranteedBase")}
              value={`${formatNumber(contract.guaranteed_base)} CZ$`}
            />
          )}
          <Row
            label={t("field.perRaceDay")}
            value={`${formatNumber(contract.per_race_day_rate)} CZ$`}
          />
          <Row
            label={t("field.length")}
            value={t("field.seasons", { count: contract.length_seasons })}
          />

          {clauses.length > 0 && (
            <div className="mt-3">
              <p className="text-cz-3 text-xs uppercase tracking-wider mb-1.5">
                {t("contract.clausesTitle")}
              </p>
              <ul className="flex flex-col gap-1">
                {clauses.map((clause) => {
                  const Icon = CLAUSE_ICONS[clause.type] ?? CoinIcon;
                  const amount = formatNumber(clause.amount);
                  const text =
                    clause.type === "signing" ? t("clause.signing", { amount })
                    : clause.type === "stage_win" ? t("clause.stageWin", { amount })
                    : clause.type === "podium"
                      ? (cap
                        ? t("clause.podiumCapped", { amount, cap: formatNumber(cap.amount) })
                        : t("clause.podium", { amount }))
                    : clause.type === "season_objective"
                      // #3192: nye tilbud bruger "top_40pct"; allerede-tegnede kontrakter kan
                      // stadig bære det gamle "top_half" (frosset ved pick, uændret retroaktivt).
                      ? t(clause.objective === "top_40pct" ? "clause.seasonObjectiveTop40" : "clause.seasonObjective", { amount })
                    : null;
                  if (!text) return null;
                  return (
                    <li key={clause.type} className="flex items-start gap-1.5 text-xs text-cz-1">
                      <Icon size={13} className="mt-0.5 shrink-0 text-cz-accent-t" aria-hidden="true" />
                      <span>{text}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {earnings && earnings.total > 0 && (
            <div className="mt-3">
              <p className="text-cz-3 text-xs uppercase tracking-wider mb-1">
                {t("contract.earningsTitle")}
              </p>
              {earnings.base > 0 && (
                <Row label={t("contract.earningsBase")} value={`${formatNumber(earnings.base)} CZ$`} />
              )}
              {earnings.signing > 0 && (
                <Row label={t("contract.earningsSigning")} value={`${formatNumber(earnings.signing)} CZ$`} />
              )}
              {earnings.raceDays > 0 && (
                <Row label={t("contract.earningsRaceDays")} value={`${formatNumber(earnings.raceDays)} CZ$`} />
              )}
              {earnings.results > 0 && (
                <Row label={t("contract.earningsResults")} value={`${formatNumber(earnings.results)} CZ$`} />
              )}
              {earnings.objective > 0 && (
                <Row label={t("contract.earningsObjective")} value={`${formatNumber(earnings.objective)} CZ$`} />
              )}
              <Row label={t("contract.earningsTotal")} value={`${formatNumber(earnings.total)} CZ$`} />
            </div>
          )}

          <p className="text-cz-3 text-xs mt-3">
            {t("contract.runsThrough", { season: contract.expires_after_season })}
          </p>
        </>
      )}
    </div>
  );
}
