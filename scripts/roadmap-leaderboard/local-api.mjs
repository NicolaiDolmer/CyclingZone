import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const endpoint = "/api/local-roadmap-contributions";
const queries = new Map([["season", "2"], ["all", "NULL"]]);

// The container has no network and contains only the two synthetic seasons.
// Project fields explicitly at the SQL boundary, even if the reader evolves.
export async function readRows(period, database = "leaderboard_draft") {
  const season = queries.get(period);
  const statement = `BEGIN READ ONLY;
    SET LOCAL ROLE leaderboard_reader;
    SELECT coalesce(json_agg(t ORDER BY handle COLLATE "C"), '[]') FROM (
      SELECT handle, rated, shipped, strong, authored
      FROM leaderboard_api.tallies(${season}::integer)
    ) AS t;
    COMMIT;`;
  const { stdout } = await exec("docker", [
    "exec", "cz-roadmap-preview-pg17", "psql", "-XqAt", "-v", "ON_ERROR_STOP=1",
    "-U", "postgres", "-d", database, "-c", statement,
  ], { timeout: 5000, maxBuffer: 2 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export function localLeaderboardApi(load = readRows) {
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
    const periods = url.searchParams.getAll("period");
    const period = periods[0] ?? "season";
    if (periods.length > 1 || !queries.has(period) ||
        [...url.searchParams.keys()].some(key => key !== "period")) {
      return send(400, { error: "Invalid period" });
    }
    try {
      const rows = await load(period);
      return send(200, { rows: rows.map(({ handle, rated, shipped, strong, authored }) =>
        ({ handle, rated, shipped, strong, authored })) });
    } catch {
      return send(503, { error: "Local leaderboard unavailable" });
    }
  };
}
