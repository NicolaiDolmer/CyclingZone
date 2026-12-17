// #9514 · Push sætter app-ikonets tal. Det skal være samme tal, som Indbakken og
// menuen viser, så reglerne er én fil, der ligger ens to steder: i drift findes
// kun backend/ (railway.backendOnlyFiles.test.js).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("reglerne for samlede beskeder er ens i backend og frontend", () => {
  assert.equal(
    read("./inboxDigestGroups.ts"),
    read("../../frontend/src/lib/inboxDigestGroups.ts"),
    "Kopiér frontend/src/lib/inboxDigestGroups.ts til backend/lib/inboxDigestGroups.ts",
  );
});
