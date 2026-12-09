// From frontend/: node scripts/local-roadmap-leaderboard.mjs
import { createServer } from "vite";
import { localLeaderboardApi } from "../../scripts/roadmap-leaderboard/local-api.mjs";

import { makePreview } from "../../scripts/roadmap-leaderboard/preview-fixture.mjs";

const port = Number(process.env.CZ_ROADMAP_PREVIEW_PORT ?? 4186);
const origin = `http://127.0.0.1:${port}`;
const preview = await makePreview();
console.log(JSON.stringify({ before: preview.before, after: preview.after }));
process.env.VITE_LOCAL_ROADMAP_CONTRIBUTIONS = "1";
process.env.VITE_API_URL = origin;
process.env.VITE_SUPABASE_URL = origin;
process.env.VITE_SUPABASE_ANON_KEY = "synthetic-local-fixture-key";
const server = await createServer({
  envDir: false,
  server: { host: "127.0.0.1", port, strictPort: true },
  plugins: [{
    name: "synthetic-roadmap-leaderboard",
    configureServer(vite) {
      vite.middlewares.use((_req, res, next) => {
        res.setHeader("Content-Security-Policy", [
          "default-src 'self'", `connect-src 'self' ws://127.0.0.1:${port}`,
          "script-src 'self' 'unsafe-inline' 'unsafe-eval'", "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:", "font-src 'self' data:", "worker-src 'self' blob:",
          "form-action 'none'", "frame-src 'none'",
        ].join("; "));
        next();
      });
      vite.middlewares.use(localLeaderboardApi((period) => preview[period]));
    },
  }],
});
await server.listen();
server.printUrls();
