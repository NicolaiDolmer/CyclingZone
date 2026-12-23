// #8737: et åbent vindue gør hele appen inaktiv. Et banner på z-toast, der dukker
// op imens, kan derfor kun bruges, hvis det ligger direkte under <body>: via
// ui/Portal eller en egen [data-cz-pwa-root]. Ellers rammer trykket det mørke
// lag og lukker vinduet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

test("alle faste bannere på z-toast ligger uden for appens eget træ", () => {
  const banners = readdirSync(SRC, { recursive: true })
    .map(String)
    .filter((file) => /\.(jsx|tsx)$/.test(file) && !/\.(test|stories)\./.test(file))
    .map((file) => ({ file, src: readFileSync(path.join(SRC, file), "utf8") }))
    .filter(({ src }) => /className="[^"]*\bfixed\b[^"]*(?<!:)\bz-toast\b/.test(src));
  assert.ok(banners.length >= 5, "fandt ikke bannerne; er mønstret forældet?");
  const inApp = banners.filter(({ src }) => !/<Portal>|data-cz-pwa-root/.test(src)).map(({ file }) => file);
  assert.deepEqual(inApp, []);
});
