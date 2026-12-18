// #9329 (ejer valg A 17/12) · RiderTypeBadge får et valgfrit `oneLine` til
// tekstformen i standardtabellen. Repoet kører node --test uden jsdom, så
// kontrakten pinnes på kilden: uden prop er alle visninger som før.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const badge = readFileSync(join(here, "RiderTypeBadge.jsx"), "utf8");

test("oneLine er valgfrit og slukket som standard", () => {
  assert.match(badge, /appearance = "badge", oneLine = false, className = ""/);
});

test("oneLine gælder kun tekstformen og sætter begge roller på én afkortet linje med fuld titel", () => {
  const branch = badge.match(/if \(appearance === "text" && oneLine\) \{[\s\S]*?\n {2}\}/)?.[0] ?? "";
  assert.ok(branch, "egen gren for tekstform med oneLine");
  assert.match(branch, /title=\{full\}/);
  assert.match(branch, /truncate whitespace-nowrap/);
  assert.match(branch, /`\$\{primaryLabel\} \/ \$\{secondaryLabel\}`/);
  assert.doesNotMatch(branch, /className="block/, "ingen anden linje");
  assert.ok(badge.indexOf('appearance === "text" && oneLine') < badge.indexOf('if (appearance === "text") {'), "oneLine-grenen ligger før den gamle tekstform");
});

test("standardvisningerne er uændrede: tekstform med rolle nummer to på egen linje, stablet og boks", () => {
  const text = badge.match(/if \(appearance === "text"\) \{[\s\S]*?\n {2}\}/)?.[0] ?? "";
  assert.match(text, /<span aria-hidden="true" className="block text-2xs leading-tight text-cz-3">\{secondaryLabel\}<\/span>/);
  assert.match(badge, /if \(stacked\) \{[\s\S]*?inline-flex flex-col items-start gap-px[\s\S]*?bg-cz-accent\/10 text-cz-accent-t/);
  assert.match(badge, /inline-flex items-center gap-1 rounded-cz font-medium leading-none whitespace-nowrap \$\{text\} \$\{pad\} bg-cz-accent\/10 text-cz-accent-t/);
  assert.match(badge, /<span aria-hidden="true" className=\{`\$\{text\} text-cz-3`\}>\/<\/span>/);
});
