// #6584 · vagt for Google Play-pakken (TWA): web-manifestet, assetlinks-skabelonen og
// android-twa/twa-manifest.json skal hele tiden sige det samme. Glider de fra hinanden,
// bygger ejeren en app der viser adresselinje, forkerte farver eller forkert pakke, og
// det opdages foerst efter en Play-upload og dagene hos Googles gennemsyn.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { isAbsolute, relative as relativePath, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { PLAY_APP_PACKAGE, PLAY_APP_PARAM, PLAY_APP_VALUE } from "./playApp.ts";

interface WebIcon { sizes: string; purpose: string; type: string }
interface WebShortcut { url: string }
interface WebManifest {
  id: string;
  name: string;
  short_name: string;
  display: string;
  start_url: string;
  scope: string;
  theme_color: string;
  background_color: string;
  icons: WebIcon[];
  shortcuts: WebShortcut[];
}
interface AssetLinkStatement {
  relation: string[];
  target: { namespace: string; package_name: string; sha256_cert_fingerprints: string[] };
}
interface TwaShortcut { name: string; shortName: string; url: string; chosenIconUrl: string }
interface TwaManifest {
  packageId: string;
  host: string;
  display: string;
  startUrl: string;
  themeColor: string;
  backgroundColor: string;
  webManifestUrl: string;
  fullScopeUrl: string;
  iconUrl: string;
  maskableIconUrl: string;
  monochromeIconUrl: string;
  enableNotifications: boolean;
  shortcuts: TwaShortcut[];
  signingKey: Record<string, string>;
}
interface VercelHeaderRule { source: string; headers: { key: string; value: string }[] }
interface VercelConfig {
  headers: VercelHeaderRule[];
  rewrites: { source: string; destination: string }[];
}

function readJson<T>(rel: string): T {
  return JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8")) as T;
}

const webManifest = readJson<WebManifest>("../../public/manifest.webmanifest");
const assetLinks = readJson<AssetLinkStatement[]>("../../public/.well-known/assetlinks.json");
const twa = readJson<TwaManifest>("../../../android-twa/twa-manifest.json");
const vercel = readJson<VercelConfig>("../../vercel.json");

// Pladsholderne hedder REPLACE_WITH_..._1/_2/_3: Googles side om Play App Signing (answer/9842756,
// laest 14/11/2026) siger, at nye apps faar tre noegler og tre fingeraftryk. Se GOOGLE_PLAY.md trin 5.
const PLACEHOLDER = /^REPLACE_WITH_SHA256_OF_PLAY_APP_SIGNING_KEY_\d$/;
const SHA256_COLON_HEX = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

test("web manifest has what a Trusted Web Activity needs", () => {
  assert.ok(webManifest.name && webManifest.short_name, "name + short_name");
  assert.equal(webManifest.display, "standalone");
  assert.ok(webManifest.start_url.startsWith("/"), "start_url is same-origin");
  assert.ok(webManifest.scope === "/" && webManifest.id, "scope + id are set");
  const has = (size: string, purpose: string) =>
    webManifest.icons.some((i) => i.sizes === size && i.purpose === purpose && i.type === "image/png");
  assert.ok(has("192x192", "any"), "192 any icon");
  assert.ok(has("512x512", "any"), "512 any icon");
  assert.ok(has("512x512", "maskable"), "512 maskable icon");
  assert.ok(has("512x512", "monochrome"), "512 monochrome icon");
  assert.match(webManifest.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(webManifest.background_color, /^#[0-9a-f]{6}$/i);
});

test("assetlinks.json is a valid Digital Asset Links statement list for the TWA package", () => {
  assert.ok(Array.isArray(assetLinks) && assetLinks.length >= 1);
  for (const statement of assetLinks) {
    assert.deepEqual(statement.relation, ["delegate_permission/common.handle_all_urls"]);
    assert.equal(statement.target.namespace, "android_app");
    assert.equal(statement.target.package_name, twa.packageId);
    assert.ok(Array.isArray(statement.target.sha256_cert_fingerprints));
    const fps = statement.target.sha256_cert_fingerprints;
    assert.ok(fps.length >= 1);
    assert.equal(new Set(fps).size, fps.length, "samme fingeraftryk to gange");
    for (const fp of fps) {
      // Skabelonen maa indeholde pladsholderne, indtil ejeren har fingeraftrykkene fra Play
      // Console; alt andet skal vaere et aegte SHA-256-fingeraftryk (store hex-par med kolon).
      assert.ok(PLACEHOLDER.test(fp) || SHA256_COLON_HEX.test(fp), `ugyldigt fingeraftryk: ${fp}`);
    }
    // Enten kun pladsholdere eller kun aegte aftryk: en halvt rettet fil er en glemt pladsholder.
    const placeholders = fps.filter((fp) => PLACEHOLDER.test(fp)).length;
    assert.ok(placeholders === 0 || placeholders === fps.length, "pladsholdere blandet med aegte fingeraftryk");
  }
});

test("twa-manifest.json follows the web manifest (host, start url, colours, icons, shortcuts)", () => {
  assert.equal(twa.host, "cyclingzone.org");
  assert.equal(twa.packageId, "org.cyclingzone.app");
  assert.equal(new URL(twa.startUrl, `https://${twa.host}`).pathname, webManifest.start_url);
  assert.equal(twa.display, webManifest.display);
  assert.equal(twa.themeColor.toLowerCase(), webManifest.theme_color.toLowerCase());
  assert.equal(twa.backgroundColor.toLowerCase(), webManifest.background_color.toLowerCase());
  assert.equal(twa.webManifestUrl, `https://${twa.host}/manifest.webmanifest`);
  assert.equal(twa.fullScopeUrl, `https://${twa.host}/`);

  // Hvert ikon pakken peger paa, skal findes i frontend/public, ellers bygger Bubblewrap en tom app.
  for (const url of [twa.iconUrl, twa.maskableIconUrl, twa.monochromeIconUrl]) {
    const path = new URL(url).pathname;
    assert.ok(existsSync(new URL(`../../public${path}`, import.meta.url)), `${url} peger paa ${path}, som ikke findes`);
  }

  const webShortcuts = webManifest.shortcuts.map((s) => s.url).sort();
  const twaShortcuts = twa.shortcuts.map((s) => new URL(s.url).pathname).sort();
  assert.deepEqual(twaShortcuts, webShortcuts);
  assert.ok(twa.shortcuts.length <= 4, "Android viser hoejst 4 genveje");
  for (const s of twa.shortcuts) {
    assert.ok(s.name && s.shortName && s.url && s.chosenIconUrl, "hver genvej skal have name, shortName, url, chosenIconUrl");
  }
});

// #6584: mærket er det eneste, der skiller appen fra spillet gemt på startskærmen. Mangler det på
// én indgang, dukker køb af Pro op i appen; står det i web-manifestet, forsvinder Pro på nettet.
test("every Play entry carries the app marker, and the web manifest never does", () => {
  for (const url of [twa.startUrl, ...twa.shortcuts.map((s) => s.url)]) {
    const params = new URL(url, `https://${twa.host}`).searchParams;
    assert.equal(params.get(PLAY_APP_PARAM), PLAY_APP_VALUE, `${url} mangler ?app=play`);
  }
  assert.equal(twa.packageId, PLAY_APP_PACKAGE);
  for (const url of [webManifest.start_url, ...webManifest.shortcuts.map((s) => s.url)]) {
    assert.ok(!url.includes(`${PLAY_APP_PARAM}=`), `${url} i web-manifestet må ikke bære appens mærke`);
  }
});

test("push is not part of the first Play release", () => {
  assert.equal(twa.enableNotifications, false);
});

test("no signing material can end up in the repo from android-twa/", () => {
  const dir = new URL("../../../android-twa/", import.meta.url);
  const ignore = readFileSync(new URL(".gitignore", dir), "utf8");
  for (const pattern of ["*.jks", "*.keystore", "*.aab", "*.apk"]) {
    assert.ok(ignore.split(/\r?\n/).includes(pattern), `android-twa/.gitignore mangler ${pattern}`);
  }
  const leaked = readdirSync(dir).filter(
    (f) => /\.(jks|keystore|p12|pfx|pem|key)$/i.test(f) || f === "keystore.properties",
  );
  assert.deepEqual(leaked, [], "en signeringsnoegle ligger i android-twa/");
  // Signeringsstien maa aldrig indeholde kodeord og aldrig pege ind i repo-mappen (dom 13/11 paa
  // #8059): standardstien ligger ved siden af repoet, og README siger altid --signingKeyPath.
  assert.ok(!("storePassword" in twa.signingKey) && !("keyPassword" in twa.signingKey));
  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const keyPath = resolvePath(fileURLToPath(dir), twa.signingKey.path);
  const rel = relativePath(repoRoot, keyPath);
  assert.ok(rel.startsWith("..") || isAbsolute(rel), `signingKey.path peger ind i repoet: ${twa.signingKey.path}`);
});

test("vercel serves assetlinks.json as JSON, short-lived, and never through the app fallback", () => {
  const rule = vercel.headers.find((h) => h.source === "/.well-known/assetlinks.json");
  assert.ok(rule, "der skal vaere en header-regel for assetlinks.json");
  const header = (key: string) => rule.headers.find((h) => h.key === key)?.value ?? "";
  assert.equal(header("Content-Type"), "application/json");
  const maxAge = Number(/max-age=(\d+)/.exec(header("Cache-Control"))?.[1] ?? Infinity);
  assert.ok(maxAge <= 3600, "kort cache, saa et nyt fingeraftryk naar ud hurtigt");
  assert.ok(!/immutable/.test(header("Cache-Control")));

  const spa = vercel.rewrites.find((r) => r.destination === "/app.html");
  assert.ok(spa, "SPA-fallback findes");
  assert.ok(
    !new RegExp(`^${spa.source}$`).test("/.well-known/assetlinks.json"),
    "assetlinks.json maa ikke omskrives til app.html",
  );
});

// #8059 (bevis til ejerens merge-kort): header-reglen for assetlinks.json rammer KUN den ene
// adresse. Vercel-kilder er path-to-regexp-moenstre; uden ':', '(', '*', '+', '?' er kilden en
// bogstavelig sti og kan ikke matche andre adresser.
test("the assetlinks header rule is a literal path and matches no other address", () => {
  const rules = vercel.headers.filter((h) => h.source.includes("well-known") || h.source.includes("assetlinks"));
  assert.equal(rules.length, 1, "praecis een regel naevner .well-known/assetlinks");
  const [rule] = rules;
  assert.equal(rule.source, "/.well-known/assetlinks.json");
  assert.ok(!/[:()*+?]/.test(rule.source), "kilden maa ikke indeholde moenster-tegn");
  for (const other of ["/", "/dashboard", "/version.json", "/manifest.webmanifest", "/.well-known/foo", "/.well-known/assetlinks.json.bak"]) {
    assert.notEqual(other, rule.source, `${other} maa ikke ramme assetlinks-reglen`);
  }
  // Content-Type saettes kun her: ingen anden header-regel tvinger en content-type paa andre filer.
  const contentTypeRules = vercel.headers.filter((h) => h.headers.some((x) => x.key.toLowerCase() === "content-type"));
  assert.deepEqual(contentTypeRules.map((h) => h.source), ["/.well-known/assetlinks.json"]);
});
