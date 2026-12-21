import { createRequire } from "node:module";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const { JSDOM } = createRequire(
  new URL("../../frontend/package.json", import.meta.url),
)("jsdom");
const origin = "https://cyclingzone.org";
const options = () => ({
  redirect: "manual",
  signal: AbortSignal.timeout(12000),
  headers: { "Accept-Language": "en" },
});

export function publicRoutes(xml) {
  const dom = new JSDOM(xml, { contentType: "application/xml" });
  try {
    const doc = dom.window.document;
    if (doc.documentElement.localName !== "urlset")
      throw new Error("Missing urlset");
    const urls = Array.from(
      doc.querySelectorAll("url > loc"),
      (el) => new URL(el.textContent.trim()),
    );
    if (
      !urls.length ||
      urls.length > 200 ||
      urls.some(
        (u) =>
          u.origin !== origin ||
          u.username ||
          u.password ||
          u.search ||
          u.hash ||
          !/^\/[a-zA-Z0-9_/-]*$/.test(u.pathname),
      )
    ) {
      throw new Error("Unexpected sitemap");
    }
    return [...new Set(urls.map((url) => url.href))];
  } finally {
    dom.window.close();
  }
}

export function inspectPage(url, html, headers) {
  const dom = new JSDOM(html, { url });
  try {
    const doc = dom.window.document;
    const canonical = doc.head.querySelectorAll('link[rel~="canonical"]');
    const errors = [],
      warnings = [];
    if (
      canonical.length !== 1 ||
      !canonical[0].getAttribute("href")?.trim() ||
      canonical[0].href !== url
    )
      errors.push("canonical");
    const robots = [
      headers.get("x-robots-tag"),
      ...Array.from(
        doc.head.querySelectorAll('meta[name="robots"],meta[name="googlebot"]'),
        (m) => m.content,
      ),
    ];
    if (robots.some((value) => /\b(noindex|none)\b/i.test(value ?? "")))
      errors.push("noindex");
    if (!doc.title.trim()) errors.push("title");
    if (!doc.head.querySelector('meta[name="description"]')?.content.trim())
      errors.push("description");
    for (const tag of [
      "og:title",
      "og:description",
      "og:image",
      "twitter:card",
    ]) {
      if (
        !doc.head
          .querySelector(`meta[property="${tag}"],meta[name="${tag}"]`)
          ?.content.trim()
      )
        warnings.push(tag);
    }
    const schemas = doc.querySelectorAll('script[type="application/ld+json"]');
    for (const schema of schemas) {
      try {
        JSON.parse(schema.textContent);
      } catch {
        warnings.push("JSON-LD");
      }
    }
    return { errors, warnings, structured: schemas.length > 0 };
  } finally {
    dom.window.close();
  }
}

export async function inspectSite(add, request = fetch) {
  let urls;
  try {
    const sitemap = await request(origin + "/sitemap.xml", options());
    if (!sitemap.ok) throw new Error("Missing sitemap");
    urls = publicRoutes(await sitemap.text());
  } catch {
    add(
      "yellow",
      "Crawl",
      "Produktionssitemap kunne ikke læses sikkert. Sidetjek mangler.",
    );
    return;
  }
  for (const url of urls) {
    const path = new URL(url).pathname;
    try {
      const response = await request(url, options());
      if (
        response.status !== 200 ||
        !response.headers.get("content-type")?.includes("text/html")
      ) {
        add(
          "red",
          "SEO",
          path + " · forventede HTML, modtog HTTP " + response.status,
        );
        continue;
      }
      const { errors, warnings, structured } = inspectPage(
        url,
        await response.text(),
        response.headers,
      );
      const note = errors.length
        ? "Kontrollér " + errors.join(", ")
        : "Titel, beskrivelse, canonical og index-direktiver OK";
      add(errors.length ? "red" : "green", "SEO", path + " · " + note);
      if (warnings.length)
        add(
          "yellow",
          "Metadata",
          path + " · kontrollér " + warnings.join(", "),
        );
      if (!structured) add("info", "Metadata", path + " · ingen JSON-LD");
    } catch {
      add("yellow", "SEO", path + " · HTML ikke målt");
    }
  }
}

export function transferKiB(report) {
  const summary = report.audits?.["resource-summary"]?.details?.items;
  const bytes = summary?.find((r) => r.resourceType === "script")?.transferSize;
  return Number.isFinite(bytes) && bytes >= 0 ? Math.round(bytes / 1024) : null;
}

export function reportLab(input, add, expected = []) {
  const missing = new Set(expected.map((u) => new URL(u).href));
  const files =
    input && statSync(input, { throwIfNoEntry: false })?.isDirectory()
      ? readdirSync(input)
          .filter((n) => /^lhr-.*\.json$/.test(n))
          .sort()
          .map((n) => join(input, n))
      : input && statSync(input, { throwIfNoEntry: false })
        ? [input]
        : [];
  if (!files.length)
    add("yellow", "Lighthouse", "Ingen produktionsmålinger tilgængelige");
  for (const file of files) {
    try {
      const report = JSON.parse(readFileSync(file, "utf8"));
      const address = new URL(
        report.finalDisplayedUrl || report.finalUrl || report.requestedUrl,
      );
      if (
        address.origin !== origin ||
        !/^\/[a-zA-Z0-9_/-]*$/.test(address.pathname) ||
        report.runtimeError
      )
        throw new Error("Invalid result");
      missing.delete(address.href);
      const js = transferKiB(report);
      const names = ["performance", "accessibility", "best-practices", "seo"];
      const scores = names.map((k) => report.categories?.[k]?.score);
      const min = Math.min(...scores.filter(Number.isFinite));
      const incomplete = js === null || !scores.every(Number.isFinite);
      const summary = names.map(
        (k, i) =>
          k +
          " " +
          (Number.isFinite(scores[i]) ? Math.round(scores[i] * 100) : "ukendt"),
      );
      const form =
        report.configSettings?.formFactor === "mobile" ? "mobil" : "desktop";
      add(
        min < 0.7 ? "red" : min < 0.9 || incomplete ? "yellow" : "green",
        "Lighthouse",
        address.pathname +
          " (" +
          form +
          ") · " +
          summary.join(", ") +
          " · JS overført " +
          (js === null ? "ukendt" : js + " KiB"),
      );
    } catch {
      add("yellow", "Lighthouse", "En måling er ufuldstændig eller ulæselig");
    }
  }
  for (const url of missing) {
    add("yellow", "Lighthouse", new URL(url).pathname + " · måling mangler");
  }
}
