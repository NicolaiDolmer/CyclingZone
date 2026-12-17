// Skriver motorens bogføring for prøveholdene til en JSON-fil (#8966). Kun hukommelse.
// node backend/scripts/captureSeasonStartCashGolden.ts <udfil>
import { writeFileSync } from "node:fs";
import { FLAG_SETS, runEngineSeasonStart, type TeamLedger } from "../lib/testdb/seasonStartCashFixture.ts";

const target = process.argv[2];
if (!target) throw new Error("Angiv en udfil");

const print = console.log;
console.log = () => {};
const golden: Record<string, TeamLedger> = {};
for (const [name, flags] of Object.entries(FLAG_SETS)) golden[name] = (await runEngineSeasonStart(flags)).ledger;
golden.withoutContracts = (await runEngineSeasonStart(FLAG_SETS.live, { contracts: false })).ledger;
console.log = print;

const json = JSON.stringify(golden, null, 1).replace(/\[\s+("[^"]+"),\s+(-?\d+)\s+\]/gu, "[$1, $2]");
writeFileSync(target, `${json}\n`);
console.log(`${Object.keys(golden).length} kørsler skrevet til ${target}`);
