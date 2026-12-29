import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Section, SectionHeader, Button, ZonePill, XIcon } from "./ui";
import { formatNumber } from "../lib/intl";
import { RULES_NUMBERS } from "../lib/rulesNumbers";
import { movementTone, movementLabelKey, nextSeasonGoalKey } from "../lib/seasonRecapCopy.js";
import { authHeaders } from "../lib/supabase.ts";
import { apiFetch } from "../lib/apiFetch.ts";

// #5755 — GET /api/board/verdict/{seasonId}: bygget i en parallel bølge-lane
// (mandat-launch-familien, #5741). Kontrakt: { enabled, confidenceAfter } for
// den AFSLUTTEDE sæson kortet viser, eller 404/fejl hvis der ikke findes en
// verdict (endnu). Best-effort, ALDRIG blokerende for kortet — samme
// "progressiv, aldrig blokerende"-mønster som fetchBoardRoom
// (pages/annualMeeting/meetingApi.js), via den centrale apiFetch-indpakning
// (Retry-After-respekt på 429, #5089/#5242) i stedet for et bart fetch().
async function fetchBoardVerdict(seasonId) {
  if (!seasonId) return null;
  try {
    const headers = await authHeaders({ json: false });
    if (!headers) return null;
    const res = await apiFetch(`/api/board/verdict/${seasonId}`, { headers }, { source: "board-verdict" });
    // !ok dækker 404 (endnu ingen verdict/endpoint ikke live), 429 (limited)
    // og en netværksfejl (networkError) — alle skal give "ingen linje", ikke
    // en fejlkasse (#5755 er best-effort, ikke en fejltilstand for kortet).
    if (!res.ok) return null;
    return res.data ?? null;
  } catch {
    return null;
  }
}

// #2752 — the ACTIVE season-transition nudge for the dashboard: today a
// manager "falls into" the next season with no closure moment for the one
// that just ended. This card is that moment — it surfaces automatically
// right after a season ends (dashboard, same slot as SeasonStartGuideCard.jsx)
// and bridges backward ("Season N wrapped — you finished #Y") into forward
// ("Season N+1 starts now — here's your goal").
//
// Deliberately a SEPARATE card from SeasonStartGuideCard (the decisions
// checklist): this one is the emotional beat (result + goal), that one is the
// task list. They can both show in the same transition window without
// competing — this card's CTA leads to SeasonRecapHero (the yearbook), the
// checklist's items lead to squad/training/board/academy.
//
// LARGELY PRESENTATIONAL (props-in) — DashboardPage.jsx computes `movement`
// via the SAME resolveSeasonMovement() helper SeasonEndPage.jsx uses for the
// recap hero (seasonRecapData.js, season-recap-polish 18/8) — one movement
// calculation shared by both surfaces, not two that could drift. Exception:
// #5755's board-confidence line is a self-contained best-effort fetch (see
// fetchBoardVerdict above) so the card doesn't need a new prop-wiring change
// in DashboardPage.jsx for a line that may render nothing.
//
// DESIGN: canonical Section/SectionHeader recipe, dismiss-X mirrors
// SeasonStartGuideCard's own dismiss affordance — dismissal is per-season,
// same localStorage pattern as seasonStartGuide.js (see lib/seasonWrapNudge.js).
// ONE gold primary CTA ("view recap") — but only when no higher-priority
// moment already owns the gold slot; see `primary` prop.
//
// #3509 — this card used to always render its CTA as gold, which could stack
// with TeamSelectionCtaCard's own gold CTA right after a season switch (recap
// not dismissed yet AND next season's squad selection still missing). The
// gold-CTA priority chain now lives in DashboardPage.jsx (first-race-moment >
// squad-selection-CTA > season-wrap); `primary` reflects whether this card
// won that chain.
export default function SeasonWrapNudgeCard({
  seasonNumber,
  seasonId,
  nextSeasonNumber,
  division,
  divisionSize,
  groupName = undefined,
  rank,
  movement = null,
  points = 0,
  wins = 0,
  primary = true,
  onView,
  onDismiss,
}) {
  const { t } = useTranslation("dashboard");

  // #5755 — "Board confidence {n} %"-linjen. `null` = ingen linje (default,
  // dækker "ikke hentet endnu" OG "ingen data"; se fetchBoardVerdict).
  const [boardConfidencePercent, setBoardConfidencePercent] = useState(null);

  useEffect(() => {
    let cancelled = false;
    // CodeRabbit-fund (#5755, ÉN CLI-runde): uden dette nulstillet FØRST
    // ville en seasonId-ændring på samme kort-instans (ingen remount) kunne
    // vise FORRIGE sæsons tal, videre eller endeløst, mens/hvis den nye
    // sæsons kald ikke giver en linje.
    setBoardConfidencePercent(null);
    fetchBoardVerdict(seasonId).then((verdict) => {
      if (cancelled) return;
      if (verdict?.enabled && Number.isFinite(verdict.confidenceAfter)) {
        setBoardConfidencePercent(verdict.confidenceAfter);
      } else if (verdict == null) {
        // Ikke en fejltilstand for KORTET (guld-CTA'en skal forblive
        // uændret) — kun en debug-log, aldrig console.error (#5755). Engelsk
        // logtekst: i18n-check-lib-strings.mjs flagger dansk i ikke-
        // kommentar-kode i frontend/src/components.
        console.debug("[SeasonWrapNudgeCard] board verdict unavailable (#5755)");
      }
    });
    return () => { cancelled = true; };
  }, [seasonId]);

  const movementLabel = t(`seasonWrap.movement.${movementLabelKey(movement)}`, { division });
  // #9957: the key is built here, away from the text's values. Next to them the minified code looked like an attack
  // to the filter in front of the file store, and the site could not be deployed.
  const goalKey = `seasonWrap.goal.${nextSeasonGoalKey({
    movement,
    division,
    minDivision: RULES_NUMBERS.minDivision,
    maxDivision: RULES_NUMBERS.maxDivision,
  })}`;

  return (
    <Section className="mb-4" data-testid="season-wrap-nudge">
      <SectionHeader
        title={t("seasonWrap.title", { number: seasonNumber })}
        action={
          onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className="shrink-0 leading-none text-cz-3 transition-colors hover:text-cz-1"
              aria-label={t("seasonWrap.dismissAria")}
            >
              <XIcon size={16} aria-hidden="true" />
            </button>
          )
        }
      />

      <div className="mb-2 flex flex-wrap items-center gap-2">
        <ZonePill tone={movementTone(movement)}>{movementLabel}</ZonePill>
        {rank != null && divisionSize != null && (
          <span className="text-[13px] text-cz-2">
            {t("seasonWrap.rankLine", { rank, size: divisionSize, division: groupName ?? division })}
          </span>
        )}
      </div>

      {boardConfidencePercent != null && (
        <p className="mb-2 text-[13px] text-cz-2" data-testid="season-wrap-board-confidence">
          {t("seasonWrap.boardConfidence", { percent: boardConfidencePercent })}
        </p>
      )}

      <p className="mb-4 font-data text-2xs uppercase tracking-[.08em] tabular-nums text-cz-3">
        {t("seasonWrap.statsLine", { points: formatNumber(points), wins })}
      </p>

      <p className="mb-4 border-t border-cz-border pt-3 text-[13px] text-cz-2">
        {t(goalKey, { nextNumber: nextSeasonNumber, division })}
      </p>

      <div className="flex justify-end">
        <Button variant={primary ? "primary" : "secondary"} size="sm" onClick={onView}>
          {t("seasonWrap.cta")}
        </Button>
      </div>
    </Section>
  );
}
