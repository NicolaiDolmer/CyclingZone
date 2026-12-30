// #7880/#6182 · /api/saved-lineup: holdets gemte startopstilling. Bag kontakten saved_lineup_7880 (slukket).
//
//   GET /:squad → { available: false } | { available: true, squad, version, slots }
//   PUT /:squad { version, slots: [{ role, riderId | null }] } → { version }
//   GET /never-pick → { available: false } | { available: true, riderIds }   (#3374)
//   PUT /never-pick/:riderId { never: true | false } → { never }
//
// version er den, siden læste (0 = ingen startopstilling endnu). Har en anden fane gemt siden, er svaret 409
// lineup_changed, og intet er ændret. Holdet kommer altid fra login, aldrig fra kaldet.
import express from "express";
import { isSquad } from "../lib/squads.js";
import { isSavedLineupOpen, LineupRefused7880, loadLineup7880, loadNeverPick3374, saveLineup7880, setNeverPick3374 } from "../lib/savedLineup7880.ts";

const PASS = (_req: any, _res: any, next: () => void) => next();

export function createSavedLineupRouter({
  supabase, requireAuth, isViewerBetaTester = async () => false, readLimiter = PASS, writeLimiter = PASS,
  captureExceptionFn = () => {}, isOpen = isSavedLineupOpen,
}: {
  supabase: any; requireAuth: any; isViewerBetaTester?: (req: any) => Promise<boolean>; readLimiter?: any; writeLimiter?: any;
  captureExceptionFn?: (err: unknown) => void; isOpen?: typeof isSavedLineupOpen;
}) {
  const router = express.Router();
  const open = async (req: any) => isOpen(supabase, { isBetaTester: await isViewerBetaTester(req) });

  // Før /:squad, ellers læses "never-pick" som en trup.
  router.get("/never-pick", requireAuth, readLimiter, async (req: any, res: any) => {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    try {
      if (!(await open(req))) return res.json({ available: false });
      res.json({ available: true, riderIds: await loadNeverPick3374(supabase, req.team.id) });
    } catch (err) {
      captureExceptionFn(err);
      res.status(500).json({ error: "never_pick_load_failed" });
    }
  });

  router.put("/never-pick/:riderId", requireAuth, writeLimiter, async (req: any, res: any) => {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    try {
      if (!(await open(req))) return res.status(409).json({ error: "saved_lineup_closed" });
      res.json(await setNeverPick3374(supabase, { teamId: req.team.id, riderId: req.params.riderId, never: req.body?.never }));
    } catch (err) {
      if (err instanceof LineupRefused7880) return res.status(err.code === "never_pick_invalid" ? 400 : 409).json({ error: err.code });
      captureExceptionFn(err);
      res.status(500).json({ error: "never_pick_save_failed" });
    }
  });

  router.get("/:squad", requireAuth, readLimiter, async (req: any, res: any) => {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    const { squad } = req.params;
    if (!isSquad(squad)) return res.status(400).json({ error: "invalid_squad" });
    try {
      if (!(await open(req))) return res.json({ available: false });
      res.json({ available: true, squad, ...await loadLineup7880(supabase, { teamId: req.team.id, squad }) });
    } catch (err) {
      captureExceptionFn(err);
      res.status(500).json({ error: "lineup_load_failed" });
    }
  });

  router.put("/:squad", requireAuth, writeLimiter, async (req: any, res: any) => {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    const { squad } = req.params;
    if (!isSquad(squad)) return res.status(400).json({ error: "invalid_squad" });
    try {
      if (!(await open(req))) return res.status(409).json({ error: "saved_lineup_closed" });
      res.json(await saveLineup7880(supabase, {
        teamId: req.team.id, squad, expectedVersion: req.body?.version, slots: req.body?.slots,
      }));
    } catch (err) {
      if (err instanceof LineupRefused7880) return res.status(err.code === "lineup_invalid" ? 400 : 409).json({ error: err.code });
      captureExceptionFn(err);
      res.status(500).json({ error: "lineup_save_failed" });
    }
  });

  return router;
}
