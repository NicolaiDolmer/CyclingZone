#!/usr/bin/env node
// #6558: Only advance the checkpoint after a complete scan and successful notification.
import { readFileSync, writeFileSync } from "node:fs";
import { planDelta } from "./indexnow-delta.mjs";
import { pathToFileURL } from "node:url";

const DEFAULT_HOST ="cyclingzone.org";
const ENDPOINT = "https://api.indexnow.org/indexnow";
const KEY_PATTERN = /^[a-zA-Z0-9-]{8,128}$/;
// IndexNow tillader maks 10.000 URL'er pr. kald; sitemap'en er langt under.
const MAX_URLS = 10000;

// Fjerner XML-kommentarer i én lineær gennemgang (CodeQL #374). En uafsluttet
// "<!--" kasserer resten af teksten, saa en kommenteret URL aldrig slipper igennem,
// og hver kommentar erstattes af et mellemrum, saa stykkerne ikke kan danne en ny "<!--".
export function stripXmlComments(text) {
  let out = "";
  let i = 0;
  for (;;) {
    const start = text.indexOf("<!--", i);
    if (start < 0) return out + text.slice(i);
    out += text.slice(i, start) + " "; // mellemrum, ikke tom streng: "<!" + "--" kan ikke samles til en ny "<!--"
    const end = text.indexOf("-->", start + 4);
    if (end < 0) return out;
    i = end + 3;
  }
}

// Udtraekker <loc>-vaerdier fra en sitemap. Kommentarer fjernes foerst, saa en
// kommenteret URL aldrig indsendes. Kun URL'er paa `host` (IndexNow kraever at
// urlList hoerer til samme host som noeglefilen); alt andet droppes.
export function extractSitemapUrls(xml, host = DEFAULT_HOST) {
  const withoutComments = stripXmlComments(String(xml || ""));
  const seen = new Set();
  const urls = [];
  for (const match of withoutComments.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
    const raw = decodeXmlEntities(match[1]);
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      continue;
    }
    if (parsed.protocol !== "https:" || parsed.hostname !== host) continue;
    const href = parsed.href;
    if (seen.has(href)) continue;
    seen.add(href);
    urls.push(href);
  }
  if (urls.length > MAX_URLS) throw new Error("Sitemap exceeds IndexNow limit");
  return urls;
}

function decodeXmlEntities(value) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

export function buildPayload({ host, key, urls }) {
  return {
    host,
    key,
    keyLocation: `https://${host}/${key}.txt`,
    urlList: urls,
  };
}

// Noeglefilen er gyldig kun hvis body === noeglen (trimmet).
export async function keyFileIsLive({ host, key, fetchImpl = fetch }) {
  const res = await fetchImpl(`https://${host}/${key}.txt`, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) return false;
  const body = (await res.text()).trim();
  return body === key;
}

// Returnerer { status: "skipped" | "submitted", count?, reason? }; kaster ved fejl.
export async function main({ env = process.env, previous = null, save = () => {}, fetchImpl = fetch, log = console.log } = {}) {
  const key = (env.INDEXNOW_KEY || "").trim();
  const host = DEFAULT_HOST;
  if (!key) {
    log("::warning::indexnow-submit: INDEXNOW_KEY er ikke sat - springer over (#6558).");
    return { status: "skipped", reason: "no-key" };
  }
  if (!KEY_PATTERN.test(key)) {
    throw new Error(`indexnow-submit: INDEXNOW_KEY matcher ikke formatet ([a-zA-Z0-9-]{8,128}), laengde ${key.length}.`);
  }

  if (!(await keyFileIsLive({ host, key, fetchImpl }))) {
    throw new Error(`indexnow-submit: noeglefilen paa https://${host}/<key>.txt svarer ikke med noeglen - indsender ikke.`);
  }

  const sitemapRes = await fetchImpl(`https://${host}/sitemap.xml`, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!sitemapRes.ok) {
    throw new Error(`indexnow-submit: sitemap.xml svarede ${sitemapRes.status}.`);
  }
  const xml = stripXmlComments(await sitemapRes.text());
  if (!xml.trimEnd().endsWith("</urlset>")) throw new Error("Incomplete sitemap");
  const urls = extractSitemapUrls(xml, host);
  if (urls.length === 0) {
    throw new Error("indexnow-submit: ingen URL'er fundet i sitemap.xml.");
  }

  const { changed, checkpoint } = await planDelta(urls, previous, fetchImpl);
  if (!changed.length) {
    await save(checkpoint);
    const status = previous ? "unchanged" : "baseline";
    log("IndexNow " + status + ": " + urls.length + " URLs checked, no POST");
    return { status, count: 0 };
  }
  if (changed.length > MAX_URLS) throw new Error("Too many IndexNow changes");
  const res = await fetchImpl(ENDPOINT, {
    redirect: "error",
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(buildPayload({ host, key, urls: changed })),
    signal: AbortSignal.timeout(30_000),
  });
  // 200 = modtaget, 202 = modtaget, noeglevalidering afventer.
  if (res.status !== 200 && res.status !== 202) {
    throw new Error(`indexnow-submit: IndexNow svarede ${res.status}.`);
  }
  await save(checkpoint);
  log(`indexnow-submit: indsendte ${changed.length} URL'er (HTTP ${res.status}).`);
  return { status: "submitted", count: changed.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const previous = process.env.INDEXNOW_PREVIOUS
    ? JSON.parse(readFileSync(process.env.INDEXNOW_PREVIOUS, "utf8")) : null;
  main({ previous, save: data => writeFileSync("indexnow-state.json", JSON.stringify(data)) }).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
