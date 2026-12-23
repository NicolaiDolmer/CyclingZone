// #9785: siden "Sæsonskiftet".
//
//   GET /season-change         hele siden: holdets linjer og rækkefølgen
//   GET /season-change/status  det lille svar bag linjen på forsiden og i kalenderen
//
// Alt indhold bor i lib/seasonChangePage9785.ts. Er kontakten slukket for spilleren, er svaret det samme
// som uden for perioden ({ visible: false }), aldrig det rå flag-stadie eller spillerens beta-status.
import { Router } from "express";
import type { Request, RequestHandler } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { evaluateFlagStage, readFlagStage } from "../lib/featureStage.js";
import { loadSeasonChangePage, loadSeasonChangeStatus, SEASON_CHANGE_PAGE_FLAG } from "../lib/seasonChangePage9785.ts";

type TeamRequest = Request & { team?: { id?: string } | null };

export function createSeasonChangeRouter({ supabase, requireAuth, isViewerBetaTester, readLimiter, reportError = () => {}, now = () => new Date() }: {
  supabase: SupabaseClient;
  requireAuth: RequestHandler;
  isViewerBetaTester: (req: Request) => Promise<boolean>;
  readLimiter: RequestHandler;
  reportError?: (error: unknown, context?: Record<string, unknown>) => void;
  now?: () => Date;
}) {
  const router = Router();

  // Beta-opslaget spares, når kontakten er tændt for alle: linjen hentes hver gang, forsiden åbnes.
  // `strict`: "intet sæsonskifte" må aldrig betyde, at kontakten ikke kunne læses. Så forsvandt linjen midt i skiftet.
  async function isOpenFor(req: Request): Promise<boolean> {
    const stage = await readFlagStage(supabase, SEASON_CHANGE_PAGE_FLAG, { strict: true });
    return evaluateFlagStage(stage) || (evaluateFlagStage(stage, { isBetaTester: true }) && await isViewerBetaTester(req));
  }

  const answer = (route: string, load: (req: Request) => Promise<unknown>): RequestHandler => async (req, res) => {
    try {
      res.json(await isOpenFor(req) ? await load(req) : { visible: false });
    } catch (error) {
      reportError(error, { tags: { route } });
      res.status(500).json({ error: "season_change_failed" });
    }
  };

  router.get("/status", requireAuth, readLimiter, answer("/season-change/status", () => loadSeasonChangeStatus(supabase, { now: now() })));
  router.get("/", requireAuth, readLimiter, answer("/season-change", async (req) => loadSeasonChangePage({
    supabase, teamId: (req as TeamRequest).team?.id ?? null, isBetaTester: await isViewerBetaTester(req), now: now(),
    reportError: (error) => reportError(error, { tags: { route: "/season-change", part: "todo" } }),
  })));

  return router;
}
