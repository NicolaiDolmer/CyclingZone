// #4847 · /api/training/train-now — "Train now" without bonus.
//
// Own route file (same factory pattern as trainingPrograms.js): api.js is shared
// by many lanes, and the test can give the router a fake Supabase. Mounted in
// api.js BEFORE `/training/:riderId`, so "train-now" is never matched as a rider id.
//
//   GET  /  -> panel state (enabled, available, locked, reason). Never 404s, so the
//              page can ask without knowing the flag.
//   POST /  -> the press (backend/lib/trainNow.js). 404 when the flag is off for
//              the viewer: the function does not exist for that player.

import express from "express";
import { loadTrainNowStatus, runTrainNow } from "../lib/trainNow.js";
import { resolveTrainNowSeason } from "../lib/trainingCutoverState9704.ts"; // #9704

const PASS = (_req, _res, next) => next();

export function createTrainNowRouter({
  supabase, requireAuth, isViewerBetaTester, loadActiveSeason, loadDaySpans,
  writeLimiter = PASS, readLimiter = PASS, captureExceptionFn = () => {}, run = runTrainNow, status = loadTrainNowStatus,
  resolveSeason = resolveTrainNowSeason, clock = () => new Date(),
}) {
  const router = express.Router();
  // #9704: one answer for the panel and the press: which season is trained today, and is
  // training closed because the season cutover is running?
  const today = async (req) => {
    const now = clock();
    return { now, ...await resolveSeason({ supabase, activeSeason: await loadActiveSeason(), team: req.team, now }) };
  };

  router.get("/", requireAuth, readLimiter, async (req, res) => {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    try {
      const isBetaTester = await isViewerBetaTester(req);
      const { season, team, now, openingSeasonNumber, afterCutover } = await today(req);
      res.json(await status({ supabase, team, seasonId: season?.id ?? null, isBetaTester, now, openingSeasonNumber, afterCutover }));
    } catch (err) {
      captureExceptionFn(err);
      res.status(500).json({ error: err.message });
    }
  });

  router.post("/", requireAuth, writeLimiter, async (req, res) => {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    try {
      const isBetaTester = await isViewerBetaTester(req);
      const { season, team, now, openingSeasonNumber, planSeasonId, rosterCutoff } = await today(req);
      // #6740: the page's explicit yes, bound to the race ids its warning showed.
      const raw = req.body?.confirmedShortRaceIds;
      const confirmedShortRaceIds = Array.isArray(raw) ? raw.filter((id) => typeof id === "string").slice(0, 50) : [];
      const result = await run({
        supabase, team, season, now, isBetaTester, loadDaySpans, confirmedShortRaceIds, openingSeasonNumber, planSeasonId, rosterCutoff,
      });
      res.status(result.status).json(result.body);
    } catch (err) {
      captureExceptionFn(err);
      res.status(500).json({ error: "train_now_failed" });
    }
  });

  return router;
}
