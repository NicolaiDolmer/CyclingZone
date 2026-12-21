import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const requireFrontend = createRequire(new URL("../../frontend/package.json", import.meta.url));
const origin = "https://cyclingzone.org";

function publicUrl(value) {
  const url = new URL(value);
  return url.origin === origin && !url.username && !url.password && !url.hash && !url.search && url.href === value;
}

export function fingerprint(html, url) {
  const { JSDOM } = requireFrontend("jsdom");
  const dom = new JSDOM(html, { url });
  try {
    const doc = dom.window.document;
    if (!doc.title || doc.querySelector('link[rel="canonical"]')?.href !== url ||
        /noindex|\bnone\b/i.test(doc.querySelector('meta[name="robots"]')?.content ?? "")) {
      throw new Error("Missing title, canonical mismatch or noindex: " + url);
    }
    const structured = Array.from(doc.querySelectorAll('script[type="application/ld+json"]'),
      el => JSON.parse(el.textContent));
    doc.querySelectorAll("script,style,svg,template,noscript").forEach(el => el.remove());
    const parts = [
      doc.documentElement.lang, doc.title, doc.querySelector('meta[name="description"]')?.content,
      doc.body.textContent.replace(/\s+/gu, " ").trim(),
      ...Array.from(doc.querySelectorAll("a[href]"), el => el.getAttribute("href")),
      structured,
      ...Array.from(doc.querySelectorAll("img"), el => [el.alt, el.src, el.srcset]),
    ];
    return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  } finally {
    dom.window.close();
  }
}

export async function planDelta(urls, previous, fetchImpl) {
  if (previous !== null && (previous?.version !== 1 || !previous.pages ||
      !Object.keys(previous.pages).length || !Object.entries(previous.pages).every(
        ([url, hash]) => publicUrl(url) && typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash)))) {
    throw new Error("Invalid IndexNow checkpoint");
  }
  if (!urls.length || !urls.every(publicUrl)) throw new Error("Invalid sitemap URLs");
  const pages = {};
  const changed = [];
  const read = url => fetchImpl(url, {
    redirect: "manual", signal: AbortSignal.timeout(15000), headers: { "Accept-Language": "en" },
  });
  for (const url of urls) {
    const response = await read(url);
    if (response.status !== 200 || !response.headers.get("content-type")?.includes("text/html") ||
        /noindex|\bnone\b/i.test(response.headers.get("x-robots-tag") ?? "")) {
      throw new Error("Unexpected public page response: " + url);
    }
    pages[url] = fingerprint(await response.text(), url);
    if (previous && previous.pages[url] !== pages[url]) changed.push(url);
  }
  for (const [url, hash] of Object.entries(previous?.pages ?? {})) {
    if (Object.hasOwn(pages, url)) continue;
    const response = await read(url);
    await response.body?.cancel();
    if ([404, 410, 301, 308].includes(response.status)) changed.push(url);
    else {
      // Removing a sitemap entry alone does not establish that a page is gone.
      pages[url] = hash;
      console.warn("::warning::Removal not confirmed: " + url + " HTTP " + response.status);
    }
  }
  return { changed, checkpoint: { version: 1, pages } };
}
