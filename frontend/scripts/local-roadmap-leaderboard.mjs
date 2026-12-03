// From frontend/: node scripts/local-roadmap-leaderboard.mjs
import { createServer } from "vite";
import { localLeaderboardApi } from "../../scripts/roadmap-leaderboard/local-api.mjs";

import { localOwnFeedback } from "../../scripts/roadmap-leaderboard/own-feedback.mjs";

const origin = "http://127.0.0.1:4186";
process.env.VITE_API_URL = origin;
process.env.VITE_SUPABASE_URL = origin;
process.env.VITE_SUPABASE_ANON_KEY = "synthetic-local-fixture-key";
const server = await createServer({
  envDir: false,
  server: { host: "127.0.0.1", port: 4186, strictPort: true },
  plugins: [{
    name: "synthetic-roadmap-leaderboard",
    configureServer(vite) {
      vite.middlewares.use((_req, res, next) => {
        res.setHeader("Content-Security-Policy", [
          "default-src 'self'", "connect-src 'self' ws://127.0.0.1:4186",
          "script-src 'self' 'unsafe-inline' 'unsafe-eval'", "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:", "font-src 'self' data:", "worker-src 'self' blob:",
          "form-action 'none'", "frame-src 'none'",
        ].join("; "));
        next();
      });
      vite.middlewares.use(localLeaderboardApi());
      vite.middlewares.use(localOwnFeedback(process.env.CZ_DRAFT_VIEWER_TOKEN));
    },
  }],
});
await server.listen();
server.printUrls();
