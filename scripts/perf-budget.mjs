#!/usr/bin/env node
// Fartloft for kernesiderne (#9079, del af #9073 punkt 6).
//
// Måler det en spiller mærker på en mellemklasse-Android, side for side:
//   LCP  (hvornår det største indhold står på skærmen)   mål 2,5 s
//   INP  (hvor længe et tryk er om at give et svar)       mål 200 ms
//   CLS  (hvor meget siden hopper mens den tegner)        mål 0,1
//   Vægt (bytes hentet over nettet før siden er klar)
//
// Sådan måles der:
//   · Den byggede frontend (frontend/dist) serveres lokalt med gzip niveau 9,
//     samme mål som scripts/check-bundle-budget.mjs.
//   · Chrome emulerer profilen i scripts/perf-budget.json: skærm, Slow 4G og
//     CPU-bremse som Lighthouse' mobilprofil. CPU-bremsen kalibreres mod
//     maskinen (profile.cpu.reference_score), så en hurtig og en langsom
//     runner måler den samme telefon.
//   · Data kommer fra e2e-suitens mocks (frontend/tests/e2e/fixtures.js).
//     Alt andet end den lokale server og de mocks afbrydes, også WebSockets,
//     så en måling aldrig rører prod (buildet i CI peger på prod-adresserne).
//   · Tallene læses med web-vitals (samme bibliotek som appen selv bruger i
//     marken), kold cache, `runs` kørsler pr. side, medianen tæller.
//   · INP kræver tryk: hver side har en lille fast række af tryk i
//     perf-budget.json. INP er det langsomste af dem.
//
// Lofterne er dagens tal og må kun blive bedre: `ceiling` må aldrig ligge
// over `baseline` (dag ét), og `--update` kan kun sænke et loft. Målene
// (LCP 2,5 s / INP 200 ms / CLS 0,1) vises ved siden af. `goal` er tallene fra
// 17/12-2026, som siderne mindst skal tilbage til (ejer 30/12, #9021).
//
// `--confirm`: er en side over loftet, eller kunne den ikke måles, måles den én
// gang til. Kun et brud i BEGGE målinger tæller, så et enkelt udsving ikke
// stopper noget. Et bekræftet brud får et DevTools-spor (--trace-dir), som kan
// åbnes i Chrome (Performance, Load profile) for at finde årsagen.
//
// Brug (kræver `npm ci` + `npm run build` i frontend/ først):
//   node scripts/perf-budget.mjs                  mål og hold op mod lofterne
//   node scripts/perf-budget.mjs --only riders    kun én side (kan gentages)
//   node scripts/perf-budget.mjs --runs 5         flere kørsler end standard
//   node scripts/perf-budget.mjs --confirm --trace-dir spor
//   node scripts/perf-budget.mjs --json r.json --md r.md
//   node scripts/perf-budget.mjs --from r.json    bedøm en gemt måling igen
//   node scripts/perf-budget.mjs --update         sænk lofter der er slået med mere end støjen
//   node scripts/perf-budget.mjs --rebaseline     sæt dag ét forfra (bevidst)
// Exit-koder: 0 = inden for lofterne, 1 = et loft er brudt, 2 = målingen
// kunne ikke gennemføres (build mangler, browser mangler, et tryk findes ikke).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import http from "node:http";
import http2 from "node:http2";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FRONTEND = join(ROOT, "frontend");
export const BUDGET_PATH = join(ROOT, "scripts", "perf-budget.json");

// Rækkefølgen er også kolonnerækkefølgen i rapporten.
export const METRICS = ["lcp_ms", "inp_ms", "cls", "transfer_kb"];
const INP_FLOOR_MS = 16;
const METRIC_LABEL = { lcp_ms: "LCP", inp_ms: "INP", cls: "CLS", transfer_kb: "Vægt" };
// Lofter rundes OP til disse trin, så et loft aldrig ligger under det målte tal.
const ROUND_STEP = { lcp_ms: 10, inp_ms: 8, cls: 0.001, transfer_kb: 0.1 };

// ── Rene funktioner (enhedstestet i perf-budget.test.mjs) ──────────────────

export function median(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Runder op til metrikkens trin (flydende-komma-støj fjernes først). */
export function roundUp(key, value) {
  const step = ROUND_STEP[key];
  const rounded = Math.ceil(Number((value / step).toFixed(6))) * step;
  return Number(rounded.toFixed(3));
}

/**
 * Medianen pr. metrik over en sides kørsler. En side tæller kun som målt når
 * et flertal af kørslerne gav et tal for metrikken: én fejlet kørsel ud af
 * tre må ikke vælte målingen, men to må heller ikke gemme sig bag den tredje.
 */
export function summarizeRuns(runs) {
  const needed = Math.floor(runs.length / 2) + 1;
  const summary = {};
  for (const key of METRICS) {
    const values = runs.map((run) => run?.[key]).filter((v) => Number.isFinite(v));
    summary[key] = values.length >= needed ? median(values) : null;
  }
  return summary;
}

/**
 * CPU-bremsen der får DENNE maskine til at ligne den telefon lofterne blev
 * målt på. Lofterne blev sat med `nominal` gange bremse på en maskine med
 * `referenceScore`; en dobbelt så hurtig maskine skal bremses dobbelt så meget.
 */
export function calibrateSlowdown({ nominal, referenceScore, hostScore, min = 1, max = 20 }) {
  if (!Number.isFinite(referenceScore) || referenceScore <= 0 || !Number.isFinite(hostScore) || hostScore <= 0) {
    return nominal;
  }
  const scaled = (nominal * hostScore) / referenceScore;
  return Number(Math.min(max, Math.max(min, scaled)).toFixed(2));
}

/** Loft plus tolerance: den største af procent-margin og fast margin. */
export function limitFor(key, ceiling, tolerance = {}) {
  const { pct = 0, abs = 0 } = tolerance[key] ?? {};
  return ceiling + Math.max((ceiling * pct) / 100, abs);
}

/**
 * Hvor meget en metrik svinger på uændret kode. Bruges kun til at sænke lofter.
 * Vægten er næsten ens hver gang, så den kan låses tæt på det målte; tidsmålene
 * har ingen egen støj i budgettet og bruger tolerancen.
 */
function noiseFor(key, ceiling, budget) {
  return limitFor(key, ceiling, budget.noise?.[key] ? budget.noise : budget.tolerance) - ceiling;
}

/** Sider der skal måles igen: over loftet, ikke målt eller med et måleproblem. */
export function pagesToConfirm(evaluation) {
  return evaluation.pages.filter((p) => p.problems.length || p.metrics.some((m) => m.status !== "ok")).map((p) => p.id);
}

/**
 * Samler to målinger, så en side kun er over loftet, hvis den var det begge gange:
 * det bedste af de to tal tæller. Et måleproblem tæller også kun, hvis det kom igen.
 */
export function confirmMeasurement(first, second) {
  const merged = structuredClone(first);
  for (const [id, again] of Object.entries(second.pages ?? {})) {
    const page = merged.pages[id];
    const summary = {};
    for (const key of METRICS) {
      const values = [page.summary?.[key], again.summary?.[key]].filter((v) => Number.isFinite(v));
      summary[key] = values.length ? Math.min(...values) : null;
    }
    merged.pages[id] = {
      ...page,
      summary,
      problems: page.problems?.length ? again.problems ?? [] : [],
      notes: [...(page.notes ?? []), ...(again.notes ?? []).map((text) => `anden måling: ${text}`)],
      measurements: [{ runs: page.runs, summary: page.summary }, { runs: again.runs, summary: again.summary }],
    };
  }
  merged.confirmed = Object.keys(second.pages ?? {});
  merged.durationMs = (first.durationMs ?? 0) + (second.durationMs ?? 0);
  return merged;
}

/**
 * Holder en måling op mod lofterne.
 * status pr. metrik: "ok" | "over" (loft + tolerance brudt) | "unmeasured".
 * `canTighten` er sand når tallet ligger så langt under loftet at støj ikke
 * forklarer det; så kan loftet sænkes med --update.
 */
export function evaluate(budget, measured, { only = null } = {}) {
  const pages = [];
  for (const page of budget.pages) {
    if (only && !only.includes(page.id)) continue;
    const result = measured.pages?.[page.id];
    const summary = result?.summary ?? {};
    const metrics = METRICS.map((key) => {
      const value = summary[key] ?? null;
      const ceiling = page.ceiling[key];
      const limit = limitFor(key, ceiling, budget.tolerance);
      const target = budget.targets[key] ?? null;
      let status = "ok";
      if (!Number.isFinite(value)) status = "unmeasured";
      else if (value > limit) status = "over";
      return {
        key,
        value,
        ceiling,
        limit,
        target,
        baseline: page.baseline[key],
        status,
        withinTarget: target == null || !Number.isFinite(value) ? null : value <= target,
        canTighten: Number.isFinite(value) && ceiling - value > noiseFor(key, ceiling, budget) && roundUp(key, value) < ceiling,
      };
    });
    pages.push({ id: page.id, label: page.label, path: page.path, metrics, problems: result?.problems ?? [], notes: result?.notes ?? [] });
  }
  const breaches = pages.flatMap((p) => p.metrics.filter((m) => m.status === "over").map((m) => ({ page: p.id, ...m })));
  const problems = [
    ...(measured.problems ?? []),
    ...pages.flatMap((p) => p.problems.map((text) => `${p.id}: ${text}`)),
    ...pages.flatMap((p) =>
      p.metrics.filter((m) => m.status === "unmeasured").map((m) => `${p.id}: ${METRIC_LABEL[m.key]} kunne ikke måles`)
    ),
  ];
  // En enkelt fejlet kørsel er kun en note: flertalsreglen i summarizeRuns
  // afgør om tallet findes. Mangler flertallet, bliver metrikken "unmeasured"
  // og dermed et problem ovenfor.
  const notes = pages.flatMap((p) => p.notes.map((text) => `${p.id}: ${text}`));
  const status = problems.length ? "error" : breaches.length ? "over" : "ok";
  return { status, pages, breaches, problems, notes };
}

/**
 * Sænker lofter der er slået med mere end støjen. Et loft kan ALDRIG stige her.
 * Støjen (noiseFor) regnes med, så en heldig måling ikke låses fast som nyt loft:
 * - der strammes kun når tallet ligger mere end støjen under loftet
 *   (samme grænse som `canTighten` i evaluate), og
 * - det nye loft er det målte tal PLUS støjen (rundet op), så næste
 *   normale måling ikke slår loftet bare fordi denne var heldig.
 * Umålte tal rører intet.
 */
export function tighten(budget, measured) {
  const next = structuredClone(budget);
  const changes = [];
  for (const page of next.pages) {
    const summary = measured.pages?.[page.id]?.summary;
    if (!summary) continue;
    for (const key of METRICS) {
      const value = summary[key];
      if (!Number.isFinite(value)) continue;
      const ceiling = page.ceiling[key];
      const margin = noiseFor(key, ceiling, budget);
      if (ceiling - value <= margin) continue;
      const candidate = roundUp(key, value + margin);
      if (candidate < ceiling) {
        changes.push({ page: page.id, key, from: page.ceiling[key], to: candidate });
        page.ceiling[key] = candidate;
      }
    }
  }
  return { budget: next, changes };
}

/** Sætter dag ét forfra: baseline OG loft bliver det målte. Kun bevidst brug. */
export function rebaseline(budget, measured, { date, hostScore }) {
  const next = structuredClone(budget);
  for (const page of next.pages) {
    const summary = measured.pages?.[page.id]?.summary;
    if (!summary) continue;
    for (const key of METRICS) {
      if (!Number.isFinite(summary[key])) throw new Error(`${page.id}: ${key} er ikke målt, kan ikke sætte dag ét`);
      page.baseline[key] = roundUp(key, summary[key]);
      page.ceiling[key] = page.baseline[key];
    }
  }
  next.baseline_measured_at = date;
  // Referencen sættes KUN når der ingen var: så blev målingen taget med den
  // nominelle bremse, og maskinens score ER referencen. Fandtes en reference,
  // er tallene allerede kalibreret mod den; at bytte den ud ville ændre den
  // emulerede telefon for alle senere kørsler (Codex-review #9484).
  const current = next.profile.cpu.reference_score;
  if (!(Number.isFinite(current) && current > 0) && Number.isFinite(hostScore)) {
    next.profile.cpu.reference_score = Math.round(hostScore);
  }
  return next;
}

/** Strukturtjek af perf-budget.json. Returnerer en liste af fejl (tom = ok). */
export function validateBudget(budget) {
  const errors = [];
  const num = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
  for (const key of ["lcp_ms", "inp_ms", "cls"]) {
    if (!num(budget?.targets?.[key])) errors.push(`targets.${key} mangler`);
  }
  if (!Number.isInteger(budget?.runs) || budget.runs < 1) errors.push("runs skal være et helt tal >= 1");
  const cpu = budget?.profile?.cpu;
  if (!num(cpu?.slowdown) || cpu.slowdown < 1) errors.push("profile.cpu.slowdown skal være >= 1");
  if (cpu?.reference_score != null && !num(cpu.reference_score)) errors.push("profile.cpu.reference_score skal være et tal eller null");
  for (const key of ["latency_ms", "download_kbps", "upload_kbps"]) {
    if (!num(budget?.profile?.network?.[key])) errors.push(`profile.network.${key} mangler`);
  }
  for (const key of ["width", "height"]) {
    if (!num(budget?.profile?.viewport?.[key])) errors.push(`profile.viewport.${key} mangler`);
  }
  for (const key of METRICS) {
    const tol = budget?.tolerance?.[key];
    const noise = budget?.noise?.[key];
    if (noise && (!num(noise.pct) || !num(noise.abs))) errors.push(`noise.${key} skal have pct og abs`);
    if (!tol || !num(tol.pct) || !num(tol.abs)) errors.push(`tolerance.${key} skal have pct og abs`);
  }
  if (!Array.isArray(budget?.pages) || budget.pages.length === 0) {
    errors.push("pages mangler");
    return errors;
  }
  const seen = new Set();
  for (const page of budget.pages) {
    const where = `pages[${page?.id ?? "?"}]`;
    if (!page?.id || seen.has(page.id)) errors.push(`${where}: id mangler eller er brugt to gange`);
    seen.add(page?.id);
    if (typeof page?.path !== "string" || !page.path.startsWith("/")) errors.push(`${where}: path skal starte med /`);
    if (typeof page?.ready !== "string" || !page.ready) errors.push(`${where}: ready-selector mangler`);
    if (page?.riders !== undefined && (!Number.isInteger(page.riders) || page.riders < 1)) errors.push(`${where}: riders skal være et helt tal >= 1`);
    if (!Array.isArray(page?.interactions) || page.interactions.length === 0) {
      errors.push(`${where}: mindst ét tryk kræves, ellers kan INP ikke måles`);
    } else {
      for (const step of page.interactions) {
        const kinds = ["tap", "type", "press"].filter((kind) => typeof step?.[kind] === "string" && step[kind]);
        if (kinds.length !== 1) errors.push(`${where}: et tryk skal have præcis én af tap/type/press`);
      }
    }
    for (const key of METRICS) {
      const baseline = page?.baseline?.[key];
      const ceiling = page?.ceiling?.[key];
      if (!num(baseline)) errors.push(`${where}: baseline.${key} mangler`);
      if (!num(ceiling)) errors.push(`${where}: ceiling.${key} mangler`);
      // Selve "må kun blive bedre"-reglen: et loft over dag ét er en forringelse.
      if (num(baseline) && num(ceiling) && ceiling > baseline) {
        errors.push(`${where}: ceiling.${key} (${ceiling}) ligger over baseline (${baseline}); lofter må kun sænkes`);
      }
    }
  }
  return errors;
}

const da = (value, digits) => value.toLocaleString("da-DK", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function formatValue(key, value) {
  if (!Number.isFinite(value)) return "ikke målt";
  if (key === "lcp_ms") return `${da(value / 1000, 2)} s`;
  if (key === "inp_ms") return `${da(value, 0)} ms`;
  if (key === "cls") return da(value, 3);
  return `${da(value, 0)} KB`;
}

function mark(metric) {
  if (metric.status === "unmeasured") return "❓";
  if (metric.status === "over") return "❌";
  return metric.withinTarget === false ? "⚠️" : "✅";
}

/** Markdown-rapport: bruges i job-oversigten, PR-kommentaren og PR-teksten. */
export function renderMarkdown(evaluation, budget, meta = {}) {
  const lines = [];
  const headline = {
    ok: "Fartloft: alle sider holder dagens loft",
    over: "Fartloft: en side er blevet langsommere eller tungere",
    error: "Fartloft: målingen kunne ikke gennemføres",
  }[evaluation.status];
  lines.push(`## ${headline}`, "");
  lines.push(
    `Mål: LCP ${formatValue("lcp_ms", budget.targets.lcp_ms)} · INP ${formatValue("inp_ms", budget.targets.inp_ms)} · ` +
      `CLS ${da(budget.targets.cls, 1)}. Profil: ${budget.profile.name}. Median af ${meta.runs ?? budget.runs} kørsler pr. side, kold cache.`,
    ""
  );
  lines.push("| Side | LCP | loft | INP | loft | CLS | loft | Vægt | loft |", "|---|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const page of evaluation.pages) {
    const cells = page.metrics.flatMap((m) => [`${mark(m)} ${formatValue(m.key, m.value)}`, formatValue(m.key, m.ceiling)]);
    lines.push(`| ${page.label} (\`${page.path}\`) | ${cells.join(" | ")} |`);
  }
  lines.push("", "✅ holder loft og mål · ⚠️ holder loftet, men er over målet · ❌ over loftet · ❓ ikke målt");
  if (evaluation.breaches.length) {
    lines.push("", "**Over loftet:**");
    for (const b of evaluation.breaches) {
      lines.push(
        `- ${b.page}: ${METRIC_LABEL[b.key]} ${formatValue(b.key, b.value)} mod loft ${formatValue(b.key, b.ceiling)} ` +
          `(med tolerance ${formatValue(b.key, b.limit)})`
      );
    }
  }
  if (meta.confirmed?.length) {
    lines.push("", `Målt to gange: ${meta.confirmed.join(", ")}. Kun et brud i begge målinger tæller.`);
  }
  const heavier = evaluation.pages.flatMap((p) => {
    const goal = budget.pages.find((page) => page.id === p.id)?.goal?.transfer_kb;
    const value = p.metrics.find((m) => m.key === "transfer_kb")?.value;
    return Number.isFinite(goal) && Number.isFinite(value) && value > goal ? [`${p.label} ${da(value - goal, 0)} KB`] : [];
  });
  if (heavier.length) lines.push("", `Tungere end målet fra 17/12: ${heavier.join(", ")}.`);
  if (evaluation.problems.length) {
    lines.push("", "**Måleproblemer:**", ...evaluation.problems.map((p) => `- ${p}`));
  }
  if (evaluation.notes?.length) {
    lines.push("", "**Enkelte kørsler fejlede (flertallet talte):**", ...evaluation.notes.map((p) => `- ${p}`));
  }
  const tightenable = evaluation.pages.flatMap((p) => p.metrics.filter((m) => m.canTighten).map((m) => `${p.id} ${METRIC_LABEL[m.key]}`));
  if (evaluation.status === "ok" && tightenable.length) {
    lines.push("", `Kan strammes med \`node scripts/perf-budget.mjs --update\`: ${tightenable.join(", ")}.`);
  }
  if (meta.cpu) {
    lines.push(
      "",
      `<sub>CPU-bremse ${da(meta.cpu.slowdown, 2)}x (maskinens score ${Math.round(meta.cpu.hostScore)}, reference ` +
        `${meta.cpu.referenceScore ?? "ingen"}) · ${meta.blockedExternal ?? 0} kald uden for den lokale server afbrudt · ` +
        `måletid ${Math.round((meta.durationMs ?? 0) / 1000)} s</sub>`
    );
  }
  return lines.join("\n") + "\n";
}

// ── Lokal server ───────────────────────────────────────────────────────────

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};
const COMPRESSIBLE = /\.(html|js|mjs|css|json|webmanifest|svg|txt|xml)$/;

// Samme skilletegn som filsystemet: "\\" deler kun en sti på Windows.
const PATH_SEPARATORS = sep === "\\" ? /[\\/]/ : /\//;

/**
 * Læser dist én gang til et opslag fra url-sti (uden skråstreg forrest) til
 * absolut fil. En mappe med index.html får også sin egen nøgle; roden er "".
 */
export function buildStaticIndex(distDir) {
  const root = resolve(distDir);
  const index = new Map();
  for (const entry of readdirSync(root, { recursive: true })) {
    const file = join(root, entry);
    if (!statSync(file).isFile()) continue;
    const segments = entry.split(sep);
    index.set(segments.join("/"), file);
    if (segments.at(-1) === "index.html") index.set(segments.slice(0, -1).join("/"), file);
  }
  return index;
}

/**
 * Hvilken fil svarer en sti til? Samme regler som prod (frontend/vercel.json)
 * og e2e-serveren: filsystemet først, mapper giver deres index.html, alt
 * andet er app-skallen app.html. Stier uden for dist afvises (null).
 *
 * Url'en er kun en nøgle i opslaget fra buildStaticIndex og bliver aldrig til
 * en filsti, så et kald kan kun ramme filer der lå i dist ved start.
 */
export function resolveStaticFile(index, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split("?")[0]);
  } catch {
    return null;
  }
  const segments = [];
  for (const segment of decoded.split(PATH_SEPARATORS)) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") segments.push(segment);
    else if (segments.pop() === undefined) return null;
  }
  const file = index.get(segments.join("/"));
  if (file) return file;
  // Et manglende hashet stykke skal give 404, ikke app-skallen forklædt som JS.
  if (decoded.startsWith("/assets/")) return null;
  return index.get("app.html") ?? null;
}

/**
 * Et kortlivet, selvsigneret certifikat, så serveren kan tale HTTP/2 som prod
 * (Vercel). Over HTTP/1.1 deler Chrome hver host i seks forbindelser, og med
 * 140 kald og 562 ms ventetid ville kø-tiden alene puste LCP op med mange
 * sekunder, som ingen spiller oplever. Kræver openssl; uden det bruges HTTP/1.1.
 */
function selfSignedCert() {
  const dir = mkdtempSync(join(tmpdir(), "perf-budget-"));
  try {
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
        "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")],
      { stdio: "ignore" }
    );
    return { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) };
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function startStaticServer(distDir, { http2Enabled = true } = {}) {
  const index = buildStaticIndex(distDir);
  const cache = new Map();
  const handler = (req, res) => {
    const file = resolveStaticFile(index, req.url ?? "/");
    if (!file) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    let entry = cache.get(file);
    if (!entry) {
      const raw = readFileSync(file);
      const compress = COMPRESSIBLE.test(file);
      entry = { body: compress ? gzipSync(raw, { level: 9 }) : raw, compress };
      cache.set(file, entry);
    }
    const headers = {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      "content-length": entry.body.length,
      "cache-control": "no-cache",
    };
    if (entry.compress) headers["content-encoding"] = "gzip";
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : entry.body);
  };
  const tls = http2Enabled ? selfSignedCert() : null;
  const server = tls ? http2.createSecureServer({ ...tls, allowHTTP1: true }, handler) : http.createServer(handler);
  if (!tls) {
    // Samme keep-alive-værn som frontend/scripts/e2e-static-server.mjs.
    server.keepAliveTimeout = 0;
    server.headersTimeout = 0;
  }
  const open = new Set();
  server.on(tls ? "session" : "connection", (s) => {
    open.add(s);
    s.on("close", () => open.delete(s));
  });
  await new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  return {
    origin: `${tls ? "https" : "http"}://127.0.0.1:${server.address().port}`,
    protocol: tls ? "h2" : "http/1.1",
    close: () =>
      new Promise((done) => {
        for (const s of open) s.destroy();
        server.close(() => done());
      }),
  };
}

// ── Måling i browseren ─────────────────────────────────────────────────────

/** Maskinens fart i JS, målt i siden (samme idé som Lighthouse' BenchmarkIndex). */
function hostBenchmark() {
  const windowMs = 400;
  const strings = () => {
    const start = performance.now();
    let iterations = 0;
    while (performance.now() - start < windowMs) {
      let s = "";
      for (let j = 0; j < 10000; j++) s += "a";
      if (s.length === 1) throw new Error("unreachable");
      iterations++;
    }
    return iterations / 10 / ((performance.now() - start) / 1000);
  };
  const arrays = () => {
    const a = [];
    const b = [];
    for (let i = 0; i < 100000; i++) a[i] = b[i] = i;
    const start = performance.now();
    let iterations = 0;
    while (iterations % 10 !== 0 || performance.now() - start < windowMs) {
      const src = iterations % 2 === 0 ? a : b;
      const tgt = iterations % 2 === 0 ? b : a;
      for (let j = 0; j < src.length; j++) tgt[j] = src[j];
      iterations++;
    }
    return iterations / 10 / ((performance.now() - start) / 1000);
  };
  return (strings() + arrays()) / 2;
}

// Kører i siden før appens egen kode: samler web-vitals' tal i window.__czPerf.
function collectVitals(vitals) {
  if (window.top !== window || !vitals) return;
  const store = (window.__czPerf = { lcp: null, inp: null, cls: null });
  const options = { reportAllChanges: true };
  vitals.onLCP((m) => {
    store.lcp = { value: m.value, target: m.attribution?.target ?? null };
  }, options);
  vitals.onCLS((m) => {
    store.cls = { value: m.value, target: m.attribution?.largestShiftTarget ?? null };
  }, options);
  vitals.onINP(
    (m) => {
      store.inp = {
        value: m.value,
        target: m.attribution?.interactionTarget ?? null,
        type: m.attribution?.interactionType ?? null,
        inputDelay: m.attribution?.inputDelay ?? null,
        processing: m.attribution?.processingDuration ?? null,
        presentation: m.attribution?.presentationDelay ?? null,
      };
    },
    { ...options, durationThreshold: 16 }
  );
}

const frameSettled = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0))));

function resolveChrome(env) {
  const candidates = [env.PERF_BUDGET_CHROME, env.CHROME_PATH, env.CHROME_BIN, "/usr/bin/google-chrome", "/opt/pw-browsers/chromium"];
  return candidates.find((path) => path && existsSync(path)) ?? null;
}

/**
 * Svarene fra spillets rytterliste til en fuld side (`riders` i perf-budget.json).
 * E2e-mockens liste er tom, og en tom liste er ikke den side, spillerne ser: pladsen
 * til 50 ryttere faldt sammen, og en forbedring lignede en forringelse (#9156).
 * Alle ryttere er danske: flag er billeder, og deres vægt hører ikke til sidens loft.
 */
export function riderListReply(list, requestUrl) {
  const params = new URL(requestUrl).searchParams;
  const ids = params.get("id")?.match(/^in\.\((.*)\)$/)?.[1].split(",").map((id) => id.replaceAll('"', ""));
  if (ids) {
    const rows = list.filter((rider) => ids.includes(rider.id));
    return { rows, range: rows.length ? `0-${rows.length - 1}/${rows.length}` : "*/0" };
  }
  const offset = Number(params.get("offset") ?? 0);
  const rows = list.slice(offset, offset + Number(params.get("limit") ?? list.length));
  return { rows, range: rows.length ? `${offset}-${offset + rows.length - 1}/${list.length}` : `*/${list.length}` };
}

async function installRiderList(tab, fixtures, count) {
  const { testRiders } = await import(pathToFileURL(join(FRONTEND, "tests", "e2e", "lib", "riders-standard-table.ts")).href);
  const list = testRiders(count).map((rider) => ({ ...rider, nationality_code: "dk" }));
  await tab.route(/\/rest\/v1\/rider_database\w*\?/, (route) => {
    const request = route.request();
    const headers = fixtures.corsHeaders(request);
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const { rows, range } = riderListReply(list, request.url());
    return route.fulfill({ status: 200, headers: { ...headers, "content-range": range }, json: rows });
  });
}

async function measureAll(budget, { only, runs, log, traceDir = null }) {
  const started = Date.now();
  const frontendRequire = createRequire(join(FRONTEND, "package.json"));
  let chromium;
  let fixtures;
  let vitalsSource;
  try {
    ({ chromium } = frontendRequire("@playwright/test"));
    vitalsSource = readFileSync(frontendRequire.resolve("web-vitals/attribution").replace(/web-vitals\.attribution\.[a-z.]+$/, "web-vitals.attribution.iife.js"), "utf8");
    fixtures = await import(pathToFileURL(join(FRONTEND, "tests", "e2e", "fixtures.js")).href);
  } catch (error) {
    throw new SetupError(`Kan ikke indlæse Playwright, web-vitals eller e2e-mocks. Kør \`npm ci\` i frontend/ først. (${error.message})`);
  }
  if (!existsSync(join(FRONTEND, "dist", "app.html"))) {
    throw new SetupError("frontend/dist/app.html findes ikke. Kør `npm run build` i frontend/ først.");
  }

  const server = await startStaticServer(join(FRONTEND, "dist"));
  const executablePath = resolveChrome(process.env);
  let browser;
  try {
    browser = await chromium.launch(executablePath ? { executablePath } : {});
  } catch (error) {
    await server.close();
    throw new SetupError(`Kan ikke starte Chrome (${executablePath ?? "Playwrights egen"}). Sæt PERF_BUDGET_CHROME til en Chrome-binær. (${error.message.split("\n")[0]})`);
  }

  const blockedExternal = [];
  const profile = budget.profile;
  const contextOptions = {
    baseURL: server.origin,
    viewport: profile.viewport,
    deviceScaleFactor: profile.device_scale_factor,
    userAgent: profile.user_agent,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
    ignoreHTTPSErrors: true,
  };
  // Intet uden for den lokale server må slippe ud. Mocks (sat pr. side) svarer
  // på Supabase- og API-kald; resten afbrydes her og tælles.
  const sealContext = async (context) => {
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith(server.origin) || url.startsWith("data:") || url.startsWith("blob:")) return route.fallback();
      blockedExternal.push(url);
      return route.abort();
    });
    // Realtime-sokler går uden om route(): de åbnes mod en stum mock og når aldrig prod.
    await context.routeWebSocket(/.*/, () => {});
  };

  const measured = { pages: {}, problems: [] };
  try {
    // 1. Log ind én gang (uden bremse) og gem sessionen. Måle-kørslerne starter
    //    derefter som en spiller der åbner appen direkte på siden, med kold cache.
    const loginContext = await browser.newContext(contextOptions);
    await sealContext(loginContext);
    const loginPage = await loginContext.newPage();
    await fixtures.stabilizePage(loginPage);
    await fixtures.installNetworkMocks(loginPage);
    await fixtures.login(loginPage);
    const storageState = await loginContext.storageState();

    // 2. Maskinens fart, så CPU-bremsen kan kalibreres.
    const benchPage = await loginContext.newPage();
    await benchPage.goto("about:blank");
    const hostScore = Math.max(await benchPage.evaluate(hostBenchmark), await benchPage.evaluate(hostBenchmark));
    await loginContext.close();
    const referenceScore = profile.cpu.reference_score ?? null;
    const slowdown = calibrateSlowdown({ nominal: profile.cpu.slowdown, referenceScore, hostScore });
    measured.cpu = { slowdown, hostScore, referenceScore, nominal: profile.cpu.slowdown };
    log(`CPU: score ${Math.round(hostScore)} (reference ${referenceScore ?? "ingen"}) → bremse ${slowdown}x`);

    const pages = budget.pages.filter((page) => !only || only.includes(page.id));
    for (const page of pages) measured.pages[page.id] = { runs: [], problems: [], notes: [] };

    // 3. Kørslerne går på skift mellem siderne, så et øjebliks støj på maskinen
    //    ikke rammer alle kørsler for én side.
    for (let run = 0; run < runs; run++) {
      for (const page of pages) {
        const entry = measured.pages[page.id];
        try {
          const result = await measureOnce({ browser, contextOptions, storageState, sealContext, fixtures, vitalsSource, server, profile, slowdown, page, traceDir });
          // Fillisten er ens fra kørsel til kørsel: gem den én gang pr. side.
          const { files, ...numbers } = result;
          entry.files ??= files;
          entry.runs.push(numbers);
          log(
            `  ${page.id.padEnd(14)} kørsel ${run + 1}: LCP ${formatValue("lcp_ms", result.lcp_ms)} · INP ${formatValue("inp_ms", result.inp_ms)} · ` +
              `CLS ${formatValue("cls", result.cls)} · ${formatValue("transfer_kb", result.transfer_kb)} i ${result.requests} kald`
          );
          for (const problem of result.problems) if (!entry.problems.includes(problem)) entry.problems.push(problem);
        } catch (error) {
          const text = `kørsel ${run + 1} fejlede: ${error.message.split("\n")[0]}`;
          entry.runs.push({ error: text });
          entry.notes.push(text);
          log(`  ${page.id.padEnd(14)} ${text}`);
        }
      }
    }
    for (const entry of Object.values(measured.pages)) entry.summary = summarizeRuns(entry.runs);
  } finally {
    await browser.close();
    await server.close();
  }
  measured.blockedExternal = [...new Set(blockedExternal.map((url) => new URL(url).origin))];
  measured.blockedExternalCount = blockedExternal.length;
  measured.protocol = server.protocol;
  measured.durationMs = Date.now() - started;
  measured.runs = runs;
  return measured;
}

async function measureOnce({ browser, contextOptions, storageState, sealContext, fixtures, vitalsSource, server, profile, slowdown, page, traceDir }) {
  const context = await browser.newContext({ ...contextOptions, storageState });
  try {
    await sealContext(context);
    await context.addInitScript({ content: `${vitalsSource}\n(${collectVitals.toString()})(typeof webVitals === "undefined" ? undefined : webVitals);` });
    const tab = await context.newPage();
    await fixtures.installNetworkMocks(tab);
    if (page.riders) await installRiderList(tab, fixtures, page.riders);
    // Mock-svar går uden om net-bremsen. Uden en ventetid her ville data stå
    // klar på 0 ms, hvilket ingen telefon oplever: giv hvert kald én rundtur.
    const mockLatency = profile.network.latency_ms;
    for (const pattern of ["**/auth/v1/**", "**/rest/v1/**", "**/api/**"]) {
      await tab.route(pattern, async (route) => {
        if (route.request().url().startsWith(server.origin)) return route.fallback();
        await new Promise((done) => setTimeout(done, mockLatency));
        return route.fallback();
      });
    }
    const pageErrors = [];
    tab.on("pageerror", (error) => pageErrors.push(error.message.split("\n")[0]));

    const cdp = await context.newCDPSession(tab);
    const requests = new Map();
    const files = [];
    let transferBytes = 0;
    let requestCount = 0;
    await cdp.send("Network.enable");
    cdp.on("Network.requestWillBeSent", (event) => requests.set(event.requestId, event.request.url));
    cdp.on("Network.loadingFinished", (event) => {
      const url = requests.get(event.requestId) ?? "";
      if (!url.startsWith(server.origin)) return;
      transferBytes += event.encodedDataLength;
      requestCount += 1;
      files.push({ path: new URL(url).pathname, kb: Number((event.encodedDataLength / 1024).toFixed(2)) });
    });
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: profile.network.latency_ms,
      downloadThroughput: Math.floor((profile.network.download_kbps * 1024) / 8),
      uploadThroughput: Math.floor((profile.network.upload_kbps * 1024) / 8),
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: slowdown });

    if (traceDir) {
      mkdirSync(traceDir, { recursive: true });
      await browser.startTracing(tab, { path: join(traceDir, `${page.id}.json`) });
    }
    const timeout = 90_000;
    await tab.goto(page.path, { waitUntil: "load", timeout });
    await tab.locator(page.ready).first().waitFor({ state: "visible", timeout });
    await tab.waitForLoadState("networkidle", { timeout });
    // Giv sene layout-skift og den sidste LCP-kandidat tid til at lande.
    await tab.waitForTimeout(1000);
    await tab.waitForLoadState("networkidle", { timeout });

    const problems = [];
    if (new URL(tab.url()).pathname !== page.path) problems.push(`siden endte på ${new URL(tab.url()).pathname} i stedet for ${page.path}`);
    if (page.riders) {
      const shown = await tab.locator("main tbody tr").count();
      if (shown !== page.riders) problems.push(`listen viste ${shown} ryttere i stedet for ${page.riders}`);
    }
    const atLoad = await tab.evaluate(() => window.__czPerf);
    const transferKb = transferBytes / 1024;
    const loadRequests = requestCount;
    const loadFiles = files.slice().sort((a, b) => b.kb - a.kb);

    for (const step of page.interactions) {
      const name = step.tap ?? step.type ?? step.press;
      try {
        if (step.tap) await tab.locator(step.tap).first().tap({ timeout: 10_000 });
        else if (step.type) await tab.keyboard.type(step.type, { delay: 120 });
        else await tab.keyboard.press(step.press);
        await tab.evaluate(frameSettled);
        await tab.waitForTimeout(250);
      } catch (error) {
        problems.push(`trykket "${name}" kunne ikke udføres (${error.message.split("\n")[0]})`);
      }
    }
    await tab.waitForTimeout(400);
    const atEnd = await tab.evaluate(() => window.__czPerf);
    if (traceDir) await browser.stopTracing();
    // web-vitals melder kun tryk over 16 ms. Er alle tryk udført uden fejl og
    // intet meldt, var det langsomste under 16 ms: så er 16 ms et ærligt loft.
    const tapsOk = !problems.some((p) => p.startsWith("trykket"));
    const inpValue = atEnd?.inp?.value ?? (tapsOk ? INP_FLOOR_MS : null);
    if (pageErrors.length) problems.push(`sidefejl: ${[...new Set(pageErrors)].slice(0, 3).join(" | ")}`);

    return {
      lcp_ms: atLoad?.lcp?.value ?? null,
      inp_ms: inpValue,
      // Et layout-skift der aldrig sker giver ingen CLS-post; så er tallet 0.
      cls: atEnd?.cls?.value ?? (atLoad?.lcp ? 0 : null),
      transfer_kb: transferKb,
      requests: loadRequests,
      files: loadFiles,
      lcp_target: atLoad?.lcp?.target ?? null,
      inp_detail: atEnd?.inp ?? null,
      cls_target: atEnd?.cls?.target ?? null,
      problems,
    };
  } finally {
    await context.close();
  }
}

class SetupError extends Error {}

// ── CLI ────────────────────────────────────────────────────────────────────

export function parseArgs(argv) {
  const args = { only: [], runs: null, json: null, md: null, from: null, confirm: false, traceDir: null, update: false, rebaseline: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new SetupError(`${arg} mangler en værdi`);
      return next;
    };
    if (arg === "--only") args.only.push(value());
    else if (arg === "--runs") args.runs = Number(value());
    else if (arg === "--json") args.json = value();
    else if (arg === "--md") args.md = value();
    else if (arg === "--from") args.from = value();
    else if (arg === "--trace-dir") args.traceDir = value();
    else if (arg === "--confirm") args.confirm = true;
    else if (arg === "--update") args.update = true;
    else if (arg === "--rebaseline") args.rebaseline = true;
    else throw new SetupError(`Ukendt argument: ${arg}`);
  }
  if (args.runs !== null && (!Number.isInteger(args.runs) || args.runs < 1)) throw new SetupError("--runs skal være et helt tal >= 1");
  if (args.update && args.rebaseline) throw new SetupError("Vælg enten --update eller --rebaseline");
  return args;
}

export async function main(argv, { budgetPath = BUDGET_PATH, log = console.log, today = null, measure = measureAll } = {}) {
  let args;
  let budget;
  try {
    args = parseArgs(argv);
    budget = JSON.parse(readFileSync(budgetPath, "utf8"));
    const errors = validateBudget(budget);
    if (errors.length) throw new SetupError(`perf-budget.json er ugyldig:\n  - ${errors.join("\n  - ")}`);
    const unknown = args.only.filter((id) => !budget.pages.some((page) => page.id === id));
    if (unknown.length) throw new SetupError(`Ukendt side i --only: ${unknown.join(", ")}`);
    if ((args.update || args.rebaseline) && args.only.length) throw new SetupError("--update og --rebaseline kræver en måling af alle sider (ingen --only)");
  } catch (error) {
    if (!(error instanceof SetupError) && !(error instanceof SyntaxError) && error.code !== "ENOENT") throw error;
    console.error(`❌ ${error.message}`);
    return 2;
  }
  const only = args.only.length ? args.only : null;
  const runs = args.runs ?? budget.runs;

  let measured;
  try {
    measured = args.from ? JSON.parse(readFileSync(args.from, "utf8")).measured : await measure(budget, { only, runs, log });
    if (!measured?.pages) throw new SetupError(`${args.from} indeholder ingen måling`);
    const again = args.confirm && !args.from ? pagesToConfirm(evaluate(budget, measured, { only })) : [];
    if (again.length) {
      log(`\nMåler igen: ${again.join(", ")}`);
      measured = confirmMeasurement(measured, await measure(budget, { only: again, runs, log }));
    }
  } catch (error) {
    console.error(`❌ ${error instanceof SetupError ? error.message : error.stack}`);
    return 2;
  }

  const evaluation = evaluate(budget, measured, { only });
  const report = renderMarkdown(evaluation, budget, {
    runs: measured.runs ?? runs,
    cpu: measured.cpu,
    blockedExternal: measured.blockedExternalCount,
    durationMs: measured.durationMs,
    confirmed: measured.confirmed,
  });
  log(`\n${report}`);
  if (args.json) writeFileSync(args.json, JSON.stringify({ status: evaluation.status, evaluation, measured }, null, 2) + "\n");
  if (args.md) writeFileSync(args.md, report);
  if (args.traceDir && evaluation.breaches.length) {
    // Sporet er kun en hjælp til at finde årsagen og må ikke ændre resultatet.
    const slow = [...new Set(evaluation.breaches.map((b) => b.page))];
    try {
      await measure(budget, { only: slow, runs: 1, log: () => {}, traceDir: args.traceDir });
      log(`DevTools-spor gemt i ${args.traceDir}: ${slow.join(", ")}`);
    } catch (error) {
      log(`DevTools-spor kunne ikke gemmes: ${error.message.split("\n")[0]}`);
    }
  }

  if (args.rebaseline || args.update) {
    if (evaluation.problems.length) {
      console.error("❌ Målingen har problemer; lofterne røres ikke.");
      return 2;
    }
    if (args.rebaseline) {
      const date = today ?? new Date().toISOString().slice(0, 10);
      writeFileSync(budgetPath, JSON.stringify(rebaseline(budget, measured, { date, hostScore: measured.cpu?.hostScore }), null, 2) + "\n");
      log("Dag ét er sat forfra: baseline og lofter er dagens tal.");
      return 0;
    }
    const { budget: next, changes } = tighten(budget, measured);
    for (const change of changes) log(`  ${change.page} ${METRIC_LABEL[change.key]}: loft ${change.from} → ${change.to}`);
    if (changes.length) writeFileSync(budgetPath, JSON.stringify(next, null, 2) + "\n");
    log(changes.length ? `${changes.length} lofter sænket.` : "Ingen lofter kunne sænkes.");
  }

  if (evaluation.status === "error") return 2;
  return evaluation.status === "over" ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
