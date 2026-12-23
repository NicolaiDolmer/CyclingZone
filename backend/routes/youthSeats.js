// #8931 · /api/youth-seat: "Deltag" i ungdomsløb. Bag kontakten youth_join (slukket).
//
//   GET    /?squad=u23|junior → { available: false } | { available: true, status, ... }  (loadYouthSeat)
//   POST   /:squad            → { outcome, seat }   tilmeld; et ekstra tryk giver samme svar
//   DELETE /:squad            → { outcome, seat }   fortryd, så længe holdet venter
//
// Reglerne bor i lib/youthSeats.ts og databasen. outcome.status siger, hvad der skete; seat er den
// nye tilstand (null, hvis den ikke kunne læses, efter at ændringen var gemt, eller siden ikke længere er åben).
import express from "express";
import { isOptOutSquad } from "../lib/youthRaceOptOut.ts";
import { isYouthJoinOpen } from "../lib/youthJoinFlag.ts";
import { hasWaitingSeat, loadYouthSeat, requestYouthSeat, withdrawYouthSeat } from "../lib/youthSeats.ts";

const PASS = (_req, _res, next) => next();
const SEATS = { isWaiting: hasWaitingSeat, load: loadYouthSeat, request: requestYouthSeat, withdraw: withdrawYouthSeat };

export function createYouthSeatsRouter({
  supabase, requireAuth, isViewerBetaTester = async () => false, writeLimiter = PASS, readLimiter = PASS,
  captureExceptionFn = () => {}, clock = () => new Date(), isOpen = isYouthJoinOpen, seats = SEATS,
}) {
  const router = express.Router();
  // Kun for testere: nye hold og comebacks kommer alligevel i køen, så den, der venter, kan se og fortryde det.
  const open = async (req, squad) => await isOpen(supabase, { isBetaTester: await isViewerBetaTester(req) })
    || (await isOpen(supabase, { engineWrite: true }) && await seats.isWaiting(supabase, { teamId: req.team.id, squad }));

  router.get("/", requireAuth, readLimiter, async (req, res) => {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    const { squad } = req.query;
    if (!isOptOutSquad(squad)) return res.status(400).json({ error: "invalid_squad" });
    try {
      if (!(await open(req, squad))) return res.json({ available: false });
      res.json({ available: true, ...await seats.load(supabase, { teamId: req.team.id, squad, now: clock() }) });
    } catch (err) {
      captureExceptionFn(err);
      res.status(500).json({ error: "youth_seat_load_failed" });
    }
  });

  const change = (action) => async (req, res) => {
    if (!req.team) return res.status(400).json({ error: "No team found" });
    const { squad } = req.params;
    if (!isOptOutSquad(squad)) return res.status(400).json({ error: "invalid_squad" });
    const args = { teamId: req.team.id, squad, now: clock() };
    let outcome;
    try {
      if (!(await open(req, squad))) return res.status(409).json({ error: "youth_join_closed" });
      outcome = await seats[action](supabase, args);
    } catch (err) {
      captureExceptionFn(err);
      return res.status(500).json({ error: "youth_seat_save_failed" });
    }
    const seat = await open(req, squad).then((ok) => (ok ? seats.load(supabase, args) : null))
      .catch((err) => { captureExceptionFn(err); return null; });
    res.json({ outcome, seat });
  };
  router.post("/:squad", requireAuth, writeLimiter, change("request"));
  router.delete("/:squad", requireAuth, writeLimiter, change("withdraw"));

  return router;
}
