// #9702 · Accept af et bonustilbud (POST /board/bonus-offer/accept), flyttet
// fra routes/api.js, så hele forløbet kan prøves mod en ægte database.
//
// Rækkefølgen er bevidst (#3578): indlæs → kontrollér sæsonen → kreditér →
// flip status → læg målet på planen og mandatet. Fejler krediteringen, forbliver
// tilbuddet 'active' og kan prøves igen. idempotency_key på
// finance-transaktionen og den status='active'-betingede flip gør et samtidigt
// dobbeltklik sikkert: anden kreditering rammer 23505 og springes over.

import { loadSingleActiveSeason } from "./activeSeasonLookup.js";
import { incrementBalanceWithAudit } from "./balanceRpc.js";
import { applyAcceptedBonusGoal } from "./boardBonusGoal.js";
import { isSeasonSwitchRunning } from "./bonusOfferDuringSwitch9744.ts";
import {
  finalizeBonusOfferAccept,
  isBonusOfferSeasonJudged,
  loadActiveBonusOffer,
} from "./boardConsequences.js";
import { FINANCE_ACTOR_TYPE, FINANCE_REASON, FINANCE_RELATED_ENTITY } from "./economyConstants.js";
import { captureException } from "./sentry.js";

/**
 * @param {object} args
 * @param {object} args.supabase
 * @param {string} args.teamId
 * @param {string} args.offerId
 * @param {string|null} [args.actorId] brugeren, der accepterer (til revisionssporet)
 * @param {boolean} [args.boardTestMode] true: intet beløb krediteres (#805)
 * @returns {Promise<{ ok: boolean, status: number, body: object }>} HTTP-status + svar
 */
export async function acceptBonusOffer({ supabase, teamId, offerId, actorId = null, boardTestMode = false }) {
  const loaded = await loadActiveBonusOffer({ supabase, teamId, offerId });
  if (!loaded.ok) {
    return { ok: false, status: 404, body: { error: "Tilbud ikke fundet eller allerede behandlet" } };
  }

  // #9744 (ejer 22/12): mens sæsonen skifter, vises tilbuddet ikke, og et ja fra
  // en gammel fane afvises. Intet udbetales, og tilbuddet står stadig åbent bagefter.
  if (await isSeasonSwitchRunning(supabase)) {
    return { ok: false, status: 409, body: { error: "The season is changing. The offer was not changed." } };
  }

  // Ejer 22/12: et tilbud, hvis sæson er dømt, afvises. Målet kan ikke længere
  // nås, så beløbet udbetales heller ikke. Intet er skrevet på dette tidspunkt,
  // og kan dommen ikke slås op, kaster opslaget, før der er udbetalt noget.
  if (await isBonusOfferSeasonJudged({ supabase, teamId, offer: loaded.offer })) {
    return {
      ok: false,
      status: 409,
      body: {
        error: "This offer belongs to a season that has ended. It can no longer be accepted.",
        errorCode: "board_bonus_offer_season_ended",
      },
    };
  }

  // Krediter holdets balance via samme finance-kontrakt som sponsor (type='bonus').
  if (!boardTestMode) {
    // Kan holdet eller sæsonen ikke læses, er intet krediteret, og tilbuddet må
    // ikke skifte status: ellers får holdet målet uden pengene.
    // #3578: status flippes IKKE, så tilbuddet forbliver 'active' og kan
    // forsøges igen i stedet for at gå tabt.
    const creditFailed = {
      ok: false,
      status: 500,
      body: {
        error: "Could not credit the bonus. The offer was not changed, please try again.",
        errorCode: "board_bonus_credit_failed",
      },
    };
    const { data: team, error: teamError } = await supabase.from("teams").select("balance").eq("id", teamId).single();
    if (teamError) {
      captureException(teamError);
      return creditFailed;
    }
    if (team) {
      // #9744: midt i sæsonskiftet kan to sæsoner være aktive; den nyeste gælder.
      let activeSeason;
      try {
        activeSeason = await loadSingleActiveSeason(supabase, { tag: "board-bonus-offer-accept" });
      } catch (seasonError) {
        captureException(seasonError);
        return creditFailed;
      }
      try {
        await incrementBalanceWithAudit(supabase, {
          teamId,
          delta: loaded.bonus_amount,
          payload: {
            type: "bonus",
            amount: loaded.bonus_amount,
            description: `Bestyrelsens bonus-tilbud accepteret (mod ekstra-mål: ${loaded.extra_goal.label})`,
            season_id: activeSeason?.id ?? null,
            actor_type: FINANCE_ACTOR_TYPE.API,
            actor_id: actorId,
            source_path: "api.board.bonusOffer.accept",
            reason_code: FINANCE_REASON.BOARD_BONUS_ACCEPTED,
            related_entity_type: FINANCE_RELATED_ENTITY.SEASON,
            related_entity_id: activeSeason?.id ?? null,
            idempotency_key: `board_bonus_offer:${loaded.offer.id}`,
          },
        }, { allowDuplicate: true });
      } catch (creditError) {
        captureException(creditError);
        return creditFailed;
      }
    }
  }

  // Kreditering bekræftet (eller sprunget over i test-mode) — flip status nu.
  await finalizeBonusOfferAccept({ supabase, offerId: loaded.offer.id });

  // Ekstra-målet lægges på 1-årsplanen og på det aktive mandat (#4856).
  // Best-effort: pengene + status er kernen af #3578-fixet, og et retry efter en
  // sekundær fejl her ville svare 404, fordi tilbuddet allerede er 'accepted'.
  if (loaded.source_board_id) {
    try {
      await applyAcceptedBonusGoal({
        supabase,
        teamId,
        offerId: loaded.offer.id,
        extraGoal: loaded.extra_goal,
      });
    } catch (goalError) {
      captureException(goalError);
    }
  }

  return {
    ok: true,
    status: 200,
    body: {
      success: true,
      bonus_amount: boardTestMode ? 0 : loaded.bonus_amount,
      extra_goal: loaded.extra_goal,
      test_mode: boardTestMode,
    },
  };
}
