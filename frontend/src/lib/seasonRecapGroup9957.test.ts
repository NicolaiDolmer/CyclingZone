import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { finishedGroupName, finishedGroupRows, finishedGroupSize } from "./seasonRecapData.js";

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

test("#9957 antallet er gruppens hold, når alle rækker er der", () => {
  const full = [1, 2, 3].map((rank_in_division) => ({ division: 4, league_division_id: 9, rank_in_division }));
  assert.equal(finishedGroupSize(full, full[1]), 3);
});

test("#9957 antallet er ukendt, når rækker mangler: aldrig nr. 20 af 3", () => {
  const partial = [2, 7, 20].map((rank_in_division) => ({ division: 4, league_division_id: 9, rank_in_division }));
  assert.equal(finishedGroupSize(partial, partial[2]), null);
  // Også holdet, hvis egen placering ligger under antallet, ville få et for lavt antal.
  assert.equal(finishedGroupSize(partial, partial[0]), null);
});

test("#9957 gruppens navn skrives uden lang tankestreg og uden gentaget Division", () => {
  assert.equal(finishedGroupName({ pool: { label: "Division 2 — A" }, division: 2 }), "2 A");
  assert.equal(finishedGroupName({ pool: { label: "Division 1" }, division: 1 }), "1");
  assert.equal(finishedGroupName({ pool: null, division: 3 }), "3");
});

test("#9957 opsummeringen regner ikke sæson-brede transfer-tal i browseren", () => {
  const page = readFileSync(new URL("../pages/SeasonEndPage.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /winners\.(active|transfer)\./);
});
