import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { authHeaders } from "../lib/supabase";
import { apiFetch } from "../lib/apiFetch.ts";
import { formatNumber } from "../lib/intl";
import { buildSponsorPayments } from "../lib/sponsorPayments";
import Button from "./ui/Button.jsx";
import { ErrorState } from "./squad/squadUi.ts";
import { SkeletonLines } from "./ui/Skeleton.jsx";
import { ChevronRightIcon } from "./ui/icons/index.jsx";

const API = import.meta.env.VITE_API_URL;

// #7928 F13 (ejer 4/12, A): Sponsorer er det fulde sted for sponsorpengene.
// Økonomi → Sponsor viser kun summen, garantien og etaperne + et link, så der
// er én kilde og ingen modsigelser. Tallene kommer fra samme buildSponsorPayments
// som Sponsorer-siden (samme endpoint, samme regnestykke).
type SponsorContract = { sponsor_name?: string | null; [key: string]: unknown };
type SponsorSeason = { number?: number | null; transactions?: unknown[]; stagesTotal?: number | null };
type ContractResponse = { contract?: SponsorContract | null; season?: SponsorSeason | null };

function money(n: number | null | undefined) {
  return `${formatNumber(n || 0)} CZ$`;
}

interface RowProps {
  label: ReactNode;
  sub?: ReactNode;
  amount: number;
  strong?: boolean;
}

function Row({ label, sub = null, amount, strong = false }: RowProps) {
  return (
    <div className="flex items-start justify-between gap-3 py-2.5 border-t border-cz-border first:border-t-0">
      <div className="min-w-0">
        <p className={`text-sm ${strong ? "text-cz-1 font-semibold" : "text-cz-2"}`}>{label}</p>
        {sub && <p className="text-cz-3 text-xs mt-0.5">{sub}</p>}
      </div>
      <p className={`font-data tabular-nums shrink-0 ${strong ? "text-cz-1 font-bold text-base" : "text-cz-1 text-sm"}`}>
        {money(amount)}
      </p>
    </div>
  );
}

export default function SponsorFinanceSummary() {
  // "sponsor" hentes først her (ikke i første indlæsning), samtidig med tallene.
  const { t, ready } = useTranslation("sponsor");
  const [contract, setContract] = useState<SponsorContract | null>(null);
  const [season, setSeason] = useState<SponsorSeason | null>(null);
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
        const headers = await authHeaders({ json: false });
        if (!headers) throw new Error("No session");
        const res = await apiFetch(`${API}/api/sponsor/contract`, { headers });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (res.data ?? {}) as ContractResponse;
        if (alive) {
          setContract(body.contract ?? null);
          setSeason(body.season ?? null);
        }
      } catch (e) {
        console.error("SponsorFinanceSummary load failed", e);
        if (alive) setError(true);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [reloadKey]);

  const payments = useMemo(
    () => buildSponsorPayments({
      contract,
      seasonNumber: season?.number ?? null,
      transactions: season?.transactions ?? [],
      stagesTotal: season?.stagesTotal ?? null,
    }),
    [contract, season],
  );

  if (loading || !ready) {
    return (
      <div className="bg-cz-card border border-cz-border rounded-cz p-5" role="status" aria-label={ready ? t("finance.loading") : undefined}>
        <SkeletonLines lines={4} />
      </div>
    );
  }

  if (error) {
    return (
      <ErrorState
        title={t("finance.errorTitle")}
        description={t("finance.error")}
        action={
          <Button variant="secondary" size="sm" onClick={retry}>
            {t("finance.retry")}
          </Button>
        }
      />
    );
  }

  const link = (
    <Link
      to="/sponsors?tab=deal"
      className="inline-flex items-center gap-1 text-sm font-medium text-cz-accent-t hover:underline"
    >
      {t("finance.link")}
      <ChevronRightIcon size={14} aria-hidden="true" />
    </Link>
  );

  if (!contract) {
    return (
      <div className="bg-cz-card border border-cz-border rounded-cz p-5">
        <h2 className="text-cz-1 font-semibold text-sm mb-2">{t("finance.title")}</h2>
        <p className="text-cz-3 text-sm mb-3">{t("finance.none")}</p>
        {link}
      </div>
    );
  }

  const { boardEffect } = payments;
  const guaranteedSub = boardEffect
    ? t(boardEffect.bonus >= 0 ? "finance.guaranteedBoardBonus" : "finance.guaranteedBoardCut", {
        pct: Math.abs(boardEffect.pct),
      })
    : null;
  const stagesSub = payments.stagesRidden != null && payments.stagesTotal != null
    ? t("finance.stagesRidden", { ridden: payments.stagesRidden, total: payments.stagesTotal })
    : null;

  return (
    <div className="bg-cz-card border border-cz-border rounded-cz p-5">
      <div className="flex items-baseline justify-between gap-3 mb-2">
        <h2 className="text-cz-1 font-semibold text-sm">{t("finance.title")}</h2>
        {payments.sponsorName && (
          <span className="text-cz-3 text-xs truncate">{payments.sponsorName}</span>
        )}
      </div>
      <Row label={t("finance.total")} amount={payments.total} strong />
      <Row label={t("finance.guaranteed")} sub={guaranteedSub} amount={payments.guaranteed.total} />
      <Row label={t("finance.stages")} sub={stagesSub} amount={payments.stages.total} />
      {/* Bonusser vises kun, når der er udbetalt nogen, så linjerne altid går op i summen. */}
      {payments.bonuses.total !== 0 && (
        <Row label={t("finance.bonuses")} amount={payments.bonuses.total} />
      )}
      <div className="pt-3 mt-1 border-t border-cz-border">{link}</div>
    </div>
  );
}
