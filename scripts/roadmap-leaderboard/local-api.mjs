const endpoint = "/api/local-roadmap-contributions";
const periods = new Set(["season", "all"]);

export function localLeaderboardApi(load) {
  return async function handle(req, res, next) {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname !== endpoint) return next();
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    function send(status, body) {
      res.statusCode = status;
      res.end(JSON.stringify(body));
    }
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return send(405, { error: "Method unavailable" });
    }
    const requested = url.searchParams.getAll("period");
    const period = requested[0] ?? "season";
    if (requested.length > 1 || !periods.has(period) ||
        [...url.searchParams.keys()].some(key => key !== "period")) {
      return send(400, { error: "Invalid period" });
    }
    try {
      const rows = await load(period);
      return send(200, { rows: rows.map(({ teamId, handle, rated, shipped, strong, authored }) =>
        ({ teamId, handle, rated, shipped, strong, authored })) });
    } catch {
      return send(503, { error: "Local leaderboard unavailable" });
    }
  };
}
