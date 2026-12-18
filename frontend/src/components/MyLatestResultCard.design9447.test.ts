// #9447 (ejer 17/12, valg 5A og 6A): det store placeringstal står i kortets egen
// tal-skrift (halvfed, tabulære cifre), ikke Bebas (TASTE P4), og "Nyt"-mærket er
// kittets neutrale Badge med hårstreg og 5 px hjørner, ikke en rund guld-pille
// (TASTE P3). Kildekode-guard: repoet kører node --test uden DOM-renderer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(__dirname, "MyLatestResultCard.jsx"), "utf8");

test("#9447 5A: placeringstallet bruger ikke Bebas (font-display)", () => {
  assert.doesNotMatch(source, /font-display/);
  assert.match(source, /font-mono text-3xl font-bold leading-none tabular-nums text-cz-1/);
});

test("#9447 6A: Nyt-mærket er den neutrale Badge, ikke en rund guld-pille", () => {
  assert.match(source, /<Badge tone="neutral">\{t\("dashboard:cards\.myResult\.newBadge"\)\}<\/Badge>/);
  assert.doesNotMatch(source, /rounded-full/);
  assert.doesNotMatch(source, /bg-cz-accent\/10/);
});
