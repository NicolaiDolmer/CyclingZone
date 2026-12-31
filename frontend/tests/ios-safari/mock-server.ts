// Prøveserveren til natprøven i rigtig Safari (#10064).
//
// Safari i simulatoren kan ikke få sine netværkskald opsnappet, som Playwright gør det.
// Derfor svarer denne server selv: spillets byggede filer OG prøvedata fra samme adresse.
// Prøvedataene er de samme som i Playwright-suiten: serveren giver installNetworkMocks()
// et objekt, der ligner en Playwright-side, og bruger de ruter, den melder ind.
// Intet kald forlader maskinen, og der er ingen hemmeligheder.
//
//   node tests/ios-safari/mock-server.ts --port 4173 [--fault all]
import { existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sirv from "sirv";
import { faultFor, faultScript, parseFault, type Fault } from "./faults.ts";

// Fast dag, så prøvedata og nedtællinger er ens hver nat (samme dag som playwright.config.js).
export const TODAY = "2026-12-16";
export const NOW = `${TODAY}T12:00:00Z`;
process.env.PLANNING_PREVIEW_TODAY ??= TODAY;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, "../..");
const DIST = path.join(FRONTEND, "dist");
const REGISTRY = path.resolve(FRONTEND, "../docs/FEATURE_REGISTRY.yml");

interface MockRequest { url(): string; method(): string; headers(): Record<string, string>; postData(): string | null; postDataJSON(): unknown }
interface Fulfill { status?: number; contentType?: string; headers?: Record<string, string>; body?: string }
interface MockRoute { request(): MockRequest; fulfill(answer: Fulfill): Promise<void> }
type Handler = (route: MockRoute) => unknown;

/** Playwrights mønstre, som prøvedataene bruger dem: `**` er alt, `*` er alt undtagen `/`. */
export function globToRegExp(glob: string): RegExp {
  const source = glob.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replace(/\*\*|\*/g, (stars) => (stars === "**" ? ".*" : "[^/]*"));
  return new RegExp(`^${source}$`);
}

/** Kontakter, der er tændt for alle spillere, så Safari ser det samme spil som dem. */
export function liveFlags(yaml: string): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const entry of yaml.split(/^ {2}- id:/m).slice(1)) {
    const flag = /^ {4}flag:\s*([\w-]+)\s*$/m.exec(entry)?.[1];
    if (flag && flag !== "null" && /^ {4}state:\s*live\s*$/m.test(entry)) flags[flag] = true;
  }
  return flags;
}

/**
 * Uret starter på `now` og går videre derfra. Bruges både i Safari og i serveren, så prøvedataenes
 * frister passer til den dag, siden tror, det er. Sendes som tekst og må ikke bruge noget udefra.
 */
export function fixClock(target: { Date: DateConstructor }, now: string): void {
  const RealDate = target.Date;
  const shift = RealDate.parse(now) - RealDate.now();
  target.Date = new Proxy(RealDate, {
    construct: (real, args, self) => Reflect.construct(real, args.length ? args : [real.now() + shift], self),
    apply: (real) => new real(real.now() + shift).toString(),
    get: (real, key) => (key === "now" ? () => real.now() + shift : Reflect.get(real, key)),
  });
}

/** Kører først i hver side: fast ur, fast sprog, svar på samtykke og en liste over fejl. */
export function headScript(now: string): string {
  return `(function () {
  (${fixClock.toString()})(window, ${JSON.stringify(now)});
  var errors = window.__czErrors = [];
  function add(kind, text) { if (errors.length < 50) errors.push(kind + ": " + String(text).slice(0, 400)); }
  window.addEventListener("error", function (e) {
    var t = e.target;
    if (t && t !== window && (t.src || t.href)) add("fil kunne ikke hentes", t.src || t.href);
    else add("fejl i siden", e.message || e.error);
  }, true);
  window.addEventListener("unhandledrejection", function (e) { add("fejl i siden", (e.reason && (e.reason.stack || e.reason.message)) || e.reason); });
  var realError = console.error;
  console.error = function () {
    add("console.error", Array.prototype.map.call(arguments, function (x) { return (x && x.message) || String(x); }).join(" "));
    return realError.apply(console, arguments);
  };
  try {
    localStorage.setItem("cz_lang", "en");
    localStorage.setItem("cz_consent_v1", JSON.stringify({ version: 1, necessary: true, analytics: false, marketing: false, email_marketing: false, updated_at: "2026-05-13T00:00:00.000Z" }));
  } catch (e) { add("fejl i siden", e); }
})();`;
}

function htmlFile(pathname: string): string | null {
  const wanted = path.join(DIST, decodeURIComponent(pathname));
  if (!wanted.startsWith(DIST)) return null;
  if (existsSync(wanted) && statSync(wanted).isFile()) return wanted.endsWith(".html") ? wanted : null;
  const index = path.join(wanted, "index.html");
  if (existsSync(index)) return index;
  // Som i drift (vercel.json): alt andet uden filendelse er appen.
  return path.extname(pathname) ? null : path.join(DIST, "app.html");
}

export async function loadRoutes(): Promise<{ pattern: RegExp; handler: Handler }[]> {
  const routes: { pattern: RegExp; handler: Handler }[] = [];
  const page = { route: async (glob: string, handler: Handler) => { routes.unshift({ pattern: globToRegExp(glob), handler }); } };
  // Før prøvedataene hentes: de regner frister ud fra uret, også når filen indlæses.
  fixClock(globalThis, NOW);
  const fixtures = await import("../e2e/fixtures.js");
  const seed = await import("../../src/preview/seedData.js");
  await fixtures.installNetworkMocks(page as never);
  const answer = (glob: string, body: (url: URL) => unknown) => page.route(glob, (route) => (
    route.request().method() === "GET"
      ? fixtures.json(route as never, body(new URL(route.request().url())))
      : fixtures.json(route as never, { ok: true })));
  const flags = liveFlags(readFileSync(REGISTRY, "utf8"));
  await answer("**/api/feature-flags**", () => ({ flags }));
  await answer("**/api/training/me**", () => seed.SEED_TRAINING);
  await answer("**/api/races/*/team-orders**", (url) => (
    (seed.SEED_TEAM_ORDERS_BY_RACE as Record<string, unknown>)[url.pathname.split("/")[3]] ?? seed.SEED_TEAM_ORDERS));
  return routes;
}

export async function startServer({ port, fault = "none" }: { port: number; fault?: Fault }): Promise<http.Server> {
  if (!existsSync(path.join(DIST, "app.html"))) throw new Error("Spillet er ikke bygget: frontend/dist/app.html mangler.");
  const routes = await loadRoutes();
  const files = sirv(DIST, { etag: true, dev: true });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      if (/^\/(api|auth\/v1|rest\/v1)\//.test(url.pathname)) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = Buffer.concat(chunks).toString("utf8");
        const request: MockRequest = {
          url: () => url.href, method: () => req.method ?? "GET", postData: () => body || null, postDataJSON: () => JSON.parse(body),
          headers: () => Object.fromEntries(Object.entries(req.headers).map(([key, value]) => [key, String(value)])),
        };
        const route: MockRoute = {
          request: () => request,
          fulfill: async (a) => {
            res.writeHead(a.status ?? 200, { ...(a.contentType ? { "content-type": a.contentType } : {}), ...a.headers });
            res.end(req.method === "HEAD" ? undefined : a.body);
          },
        };
        const match = routes.find(({ pattern }) => pattern.test(url.href));
        if (match) await match.handler(route);
        if (!res.writableEnded) { res.writeHead(501); res.end("ingen prøvedata"); }
        return;
      }
      if (url.pathname.startsWith("/realtime/")) { res.writeHead(404); res.end(); return; }
      const file = req.method === "GET" ? htmlFile(url.pathname) : null;
      if (file) {
        const scripts = [headScript(NOW), faultScript(faultFor(fault, url.pathname))].filter(Boolean);
        const html = readFileSync(file, "utf8").replace(/<head>/i, () => `<head>${scripts.map((s) => `<script>${s}</script>`).join("")}`);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(html);
        return;
      }
      files(req, res, () => { res.writeHead(404); res.end(); });
    } catch (error) {
      console.error("prøveserver: %s %s:", req.method, req.url, error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const flag = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
  const port = Number(flag("--port") ?? 4173);
  await startServer({ port, fault: parseFault(flag("--fault")) });
  console.log(`prøveserver: http://127.0.0.1:${port}`);
}
