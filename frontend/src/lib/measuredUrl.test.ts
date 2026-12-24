import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { POSTHOG_URL_KEYS, VERCEL_URL_KEYS, measuredUrl } from "./measuredUrl.ts";

const full = "https://cyclingzone.org/riders?q=Hemmelig&new_field=Hemmelig&tab=all&utm_source=mail&gclid=abc#Hemmelig";

test("#9824: kun hvidlistens felter bliver i adressen; Vercel beholder også annonce-id'er", () => {
  assert.equal(measuredUrl(full, POSTHOG_URL_KEYS), "https://cyclingzone.org/riders?tab=all&utm_source=mail");
  assert.equal(measuredUrl(full, VERCEL_URL_KEYS), "https://cyclingzone.org/riders?tab=all&utm_source=mail&gclid=abc");
  assert.equal(measuredUrl("/riders?q=Hemmelig", VERCEL_URL_KEYS), "/riders");
  for (const same of ["", "/riders", "https://cyclingzone.org/", "Hvem? Mig", "a/b?c"]) assert.equal(measuredUrl(same, VERCEL_URL_KEYS), same);
});

test("#9824: Vercel får den rensede adresse på både sidevisninger og hændelser, og ingen bliver væk", () => {
  const source = readFileSync(new URL("./vercelAnalyticsIntegration.jsx", import.meta.url), "utf8");
  assert.match(source, /<Analytics beforeSend=\{redactEventUrl\} \/>/);
  const body = source.slice(source.indexOf("function redactEventUrl"), source.indexOf("// Mounted inside"));
  assert.match(body, /const clean = \{ \.\.\.event, url: measuredUrl\(event\.url, VERCEL_URL_KEYS\) \};\s*if \(event\.type !== "event"\) return clean;/);
  assert.doesNotMatch(body, /return (null|false|event);/);
});
