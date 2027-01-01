// GET /api/public/team-name?name=… — kun "er navnet optaget?", til oprettelsen før login.
//
// Svaret er vejledende: PUT /api/teams/my og databasens unikke indeks afgør det, når holdet oprettes
// (lib/teamProfileEngine.js). Samme sammenligning som dér. Intet om holdet, der har navnet, slipper ud.
//
//   200 { taken: boolean } · 400 invalid_team_name · 429 · 500 team_name_check_failed
import express, { type Request, type Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { SupabaseClient } from "@supabase/supabase-js";
import { likeEscape } from "../lib/likeEscape.js";
import { logRateLimited } from "../lib/rateLimitLog.ts";
import { captureException } from "../lib/sentry.js";

const MIN_LENGTH = 3; // som oprettelsen
const MAX_LENGTH = 100;

export function createTeamNameCheckRouter({ supabase, limit = 20 }: { supabase: SupabaseClient; limit?: number }) {
  const router = express.Router();
  // Uden login og før api.js' fælles grænser. En spiller prøver få navne; en liste over hold kan ikke hentes sådan.
  const limiter = rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: (req) => `public-team-name:${ipKeyGenerator(req.ip ?? "")}`,
    skip: () => process.env.RATE_LIMIT_DISABLED === "1",
    handler: (req, res, _next, options) => {
      logRateLimited("public-team-name", req);
      res.status(options.statusCode).json({ error: "rate_limited" });
    },
  });

  router.get("/", limiter, async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store");
    const name = typeof req.query.name === "string" ? req.query.name.trim() : "";
    if (name.length < MIN_LENGTH || name.length > MAX_LENGTH) return res.status(400).json({ error: "invalid_team_name" });
    try {
      const { data, error } = await supabase.from("teams").select("name").ilike("name", likeEscape(name));
      if (error) throw new Error(error.message);
      // PostgREST læser også * som jokertegn, og det kan ikke escapes: kun hele navnet tæller.
      const wanted = name.toLowerCase();
      return res.json({ taken: (data ?? []).some((team) => String(team.name).toLowerCase() === wanted) });
    } catch (err) {
      captureException(err, { tags: { route: "public-team-name" } });
      console.error("[public-team-name] lookup failed", err instanceof Error ? err.message : err);
      return res.status(500).json({ error: "team_name_check_failed" });
    }
  });
  return router;
}
