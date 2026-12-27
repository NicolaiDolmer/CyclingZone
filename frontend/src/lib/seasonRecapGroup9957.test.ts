import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { finishedGroupName, finishedGroupRows } from "./seasonRecapData.js";

// #9957 · Placeringen er holdets rang i sin egen gruppe, så antallet skal være
// gruppens hold i den afsluttede sæson, ikke alle managere i divisionen.
type Row = { team_id: string; division: number; league_division_id: number | null; team?: { is_ai: boolean } };

const rows: Row[] = [
  { team_id: "me", division: 2, league_division_id: 2 },
  { team_id: "ai", division: 2, league_division_id: 2, team: { is_ai: true } },
  { team_id: "other-group", division: 2, league_division_id: 3 },
  { team_id: "no-group", division: 2, league_division_id: null },
  { team_id: "no-group-other-division", division: 3, league_division_id: null },
];

test("#9957 kun holdene i egen gruppe tælles, AI-hold med", () => {
  assert.deepEqual(finishedGroupRows(rows, rows[0]).map((r) => (r as Row).team_id), ["me", "ai"]);
});

test("#9957 uden gruppe falder optællingen tilbage til divisionen", () => {
  assert.deepEqual(finishedGroupRows(rows, rows[3]).map((r) => (r as Row).team_id), ["no-group"]);
});

test("#9957 gruppens navn skrives uden lang tankestreg og uden gentaget Division", () => {
  assert.equal(finishedGroupName("Division 2 — A", 2), "2 A");
  assert.equal(finishedGroupName("Division 1", 1), "1");
  assert.equal(finishedGroupName(null, 3), "3");
});

test("#9957 opsummeringen regner ikke sæson-brede transfer-tal i browseren", () => {
  const page = readFileSync(new URL("../pages/SeasonEndPage.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /winners\.(active|transfer)\./);
});
