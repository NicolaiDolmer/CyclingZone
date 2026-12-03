import { timingSafeEqual } from "node:crypto";

// Synthetic session adapter. At integration, the authenticated principal and the
// formal decision come from the host application, never from a URL parameter.
export function localOwnFeedback(token) {
  return (req, res, next) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname !== "/api/local-roadmap-own-feedback") return next();
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Vary", "Cookie");
    function send(status, value) {
      res.statusCode = status;
      res.end(JSON.stringify(value));
    }
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return send(405, { error: "Method unavailable" });
    }
    if (url.search) return send(400, { error: "Unexpected parameter" });
    const credentials = (req.headers.cookie ?? "").split(";").map(x => x.trim())
      .filter(x => x.startsWith("cz_draft_viewer="));
    const offered = Buffer.from(credentials[0]?.slice("cz_draft_viewer=".length) ?? "");
    const expected = Buffer.from(token ?? "");
    if (!expected.length || credentials.length !== 1 || offered.length !== expected.length ||
        !timingSafeEqual(offered, expected)) return send(401, { error: "Sign in required" });
    return send(200, { decision: "declined-after-feedback", ownIdeaScore: 2 });
  };
}
