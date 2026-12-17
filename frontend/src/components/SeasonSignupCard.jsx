// [epic #4592 del 3] "Tilmeld dig næste sæson"-knap (#452) — dashboard-kort.
//
// Vises KUN når backend siger enabled (app_config season_signup_enabled,
// default off — seasonSignupFlag.js) OG eligible (parkeret ELLER inaktiv-
// kandidat, SAMME definition som parkerings-sweepen bruger til selve
// udvælgelsen, managerParking.selectTeamsToPark — 30 dage uden login).
//
// For et SOVENDE hold er kortet presentational (props-in, no fetch) — samme
// princip som SeasonWrapNudgeCard/TeamSelectionCtaCard: DashboardPage.jsx henter
// GET /api/season/signup-status og POST'er /api/season/signup, best-effort
// (forsvinder stille ved fejl, docs/DASHBOARD_RULES.md §3).
//
// #8970: after the server confirms the return, refresh Dashboard's team and
// comeback data so the guide also persists across a reload.
// Placering (ejer-go 23/9, #452): øverst i indholdsflowet, lige under trup-/
// kontrakt-advarslerne og over dagens etaper — samme konto-risiko-klasse som
// dem (DASHBOARD_RULES.md §2). Før lå kortet blandt de betingede engangskort
// og endte under folden på telefonen. Bygges som Card, ikke banner (§3:
// "maks én nudge-banner ad gangen" gælder kun banner-formen).
//
// `signedUp` erstatter knappen med en bekræftelse i stedet for at skjule
// kortet — P11 (TASTE.md): siden skal altid vise den sande nuværende
// tilstand, aldrig et transient "tak"-flueben der kan komme ud af sync med
// serveren ved næste load. Comeback-bekræftelsen vises først, når serveren
// har svaret med den nye division.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Card, Button, CheckIcon, RefreshIcon } from "./ui";
import { supabase } from "../lib/supabase";
import { apiFetch } from "../lib/apiFetch.ts";

// POST /api/season/comeback. Returnerer den nye division, eller null ved fejl.
export async function requestSeasonComeback() {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  if (!token) return { error: "comeback_failed" };
  const res = await apiFetch("/api/season/comeback", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  }, { source: "season-comeback" });
  const data = /** @type {{ division?: number | null, error?: string } | null} */ (res.data);
  const division = Number(data?.division);
  if (data?.error === "not_parked") return { returned: true };
  if (!res.ok || data?.division == null || !Number.isFinite(division)) {
    return { error: data?.error ?? "comeback_failed" };
  }
  return { returned: true, division };
}

export default function SeasonSignupCard({
  nextSeasonNumber,
  parked = false,
  signedUp = false,
  submitting = false,
  primary = true,
  onSignUp,
  onComeback,
  onErrorChange,
  requestComeback = requestSeasonComeback,
}) {
  const { t } = useTranslation("dashboard");
  const [comebackSubmitting, setComebackSubmitting] = useState(false);
  const [comebackError, setComebackErrorState] = useState(/** @type {string | null} */ (null));
  // #9447 (kontrol af b976a32a): Dashboard får besked, når den røde fejl står, så
  // "Næste træk" ikke samtidig siger, at intet kræver handling.
  /** @param {string | null} error */
  function setComebackError(error) {
    setComebackErrorState(error);
    onErrorChange?.(Boolean(error));
  }

  async function handleComeback() {
    setComebackSubmitting(true);
    setComebackError(null);
    try {
      const result = await requestComeback();
      if (result?.returned) await onComeback?.();
      else setComebackError(result?.error ?? "comeback_failed");
    } catch {
      setComebackError("comeback_failed");
    } finally {
      setComebackSubmitting(false);
    }
  }

  const done = !parked && signedUp;
  const errorKey = comebackError === "no_active_season" ? "comeback.noActiveSeason"
    : comebackError === "no_pool_available" ? "comeback.noPool" : "seasonSignup.comebackError";
  let title;
  let body;
  if (parked) {
    title = t("seasonSignup.titleParked");
    body = t("comeback.beforeClick");
  } else {
    title = t("seasonSignup.titleDormant", { number: nextSeasonNumber });
    body = signedUp
      ? t("seasonSignup.confirmed", { number: nextSeasonNumber })
      : t("seasonSignup.bodyDormant", { number: nextSeasonNumber });
  }

  return (
    <Card className="mb-4 p-5 flex flex-col sm:flex-row sm:items-center gap-4" data-testid="season-signup-card">
      <div className="flex items-start gap-3 min-w-0 flex-1">
        <span className="shrink-0 mt-0.5 text-cz-accent-t" aria-hidden="true">
          {done ? <CheckIcon size={20} /> : <RefreshIcon size={20} />}
        </span>
        <div className="min-w-0">
          <h2 className="font-semibold text-cz-1 text-sm">{title}</h2>
          <p className="text-cz-3 text-xs mt-0.5" aria-live="polite">{body}</p>
          {parked && comebackError && (
            <p className="text-cz-danger text-xs mt-1" role="alert">{t(errorKey)}</p>
          )}
        </div>
      </div>
      {!done && (
        <Button
          variant={primary ? "primary" : "secondary"}
          size="sm"
          onClick={parked ? handleComeback : onSignUp}
          loading={parked ? comebackSubmitting : submitting}
          className="shrink-0 self-start sm:self-auto"
        >
          {t(parked ? "seasonSignup.ctaComeback" : "seasonSignup.cta")}
        </Button>
      )}
    </Card>
  );
}
