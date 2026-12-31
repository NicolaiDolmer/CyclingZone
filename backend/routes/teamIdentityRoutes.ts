// #5115 / #3984: the team's look and country.
//
//   GET /teams/identities   { enabled, teams: [{ team_id, livery, country }] }  only teams that have chosen
//   GET /teams/my/identity  the caller's own, with a waiting change of country, and the jersey's sponsors
//   PUT /teams/my/identity  { version?, livery?, team_country?, manager_country? }; 409 when version is old
//
// Kept apart from PUT /teams/my, which also repairs the team's economy fields. The rules live in
// lib/teamIdentityService.ts. Mounted before /teams/:id in api.js, so "identities" is never read as an id.
import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isTeamIdentityEnabled, listTeamIdentities, readKitSponsors, readOwnTeamIdentity, saveOwnTeamIdentity } from "../lib/teamIdentityService.ts";

type AuthedRequest = Request & { user: { id: string } };

export function createTeamIdentityRouter({ supabase, requireAuth, isViewerBetaTester, readLimiter, writeLimiter, reportError = () => {} }: {
  supabase: SupabaseClient;
  requireAuth: RequestHandler;
  isViewerBetaTester: (req: Request) => Promise<boolean>;
  readLimiter: RequestHandler;
  writeLimiter: RequestHandler;
  reportError?: (error: unknown, context?: Record<string, unknown>) => void;
}) {
  const router = Router();
  const enabledFor = async (req: Request) => isTeamIdentityEnabled(supabase, { isBetaTester: await isViewerBetaTester(req) });

  function failed(res: Response, message: string, errorCode: string) {
    return res.status(500).json({ error: message, errorCode });
  }
  const unavailable = (res: Response) => res.status(403).json({ error: "Team looks are not available", errorCode: "team_identity_unavailable" });
  const noTeam = (res: Response) => res.status(404).json({ error: "Team not found", errorCode: "team_not_found" });

  router.get("/identities", requireAuth, readLimiter, async (req, res) => {
    try {
      if (!(await enabledFor(req))) return res.json({ enabled: false, teams: [] });
      return res.json({ enabled: true, teams: await listTeamIdentities(supabase) });
    } catch (error) {
      reportError(error, { tags: { route: "GET /teams/identities" } });
      return failed(res, "Could not load team looks", "team_identity_load_failed");
    }
  });

  router.get("/my/identity", requireAuth, readLimiter, async (req, res) => {
    try {
      if (!(await enabledFor(req))) return unavailable(res);
      const identity = await readOwnTeamIdentity(supabase, (req as AuthedRequest).user.id);
      if (!identity) return noTeam(res);
      return res.json({ identity, sponsors: await readKitSponsors(supabase, identity.team_id) });
    } catch (error) {
      reportError(error, { tags: { route: "GET /teams/my/identity" } });
      return failed(res, "Could not load team looks", "team_identity_load_failed");
    }
  });

  router.put("/my/identity", requireAuth, writeLimiter, async (req, res) => {
    try {
      if (!(await enabledFor(req))) return unavailable(res);
      // Without the version the player was looking at, an old tab could write over a newer choice.
      if (!Number.isInteger(req.body?.version)) {
        return res.status(400).json({ error: "Invalid choice", errorCode: "team_identity_invalid", field: "version" });
      }
      const result = await saveOwnTeamIdentity(supabase, { userId: (req as AuthedRequest).user.id, input: req.body });
      if (result.ok) return res.json({ identity: result.identity });
      if (result.reason === "no_team") return noTeam(res);
      if (result.reason === "conflict") {
        return res.status(409).json({ error: "The team was changed somewhere else", errorCode: "team_identity_changed" });
      }
      return res.status(400).json({ error: "Invalid choice", errorCode: "team_identity_invalid", field: result.field });
    } catch (error) {
      reportError(error, { tags: { route: "PUT /teams/my/identity" } });
      return failed(res, "Could not save the team look", "team_identity_save_failed");
    }
  });

  return router;
}
