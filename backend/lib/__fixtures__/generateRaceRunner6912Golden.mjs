// #6912: skriver den frosne fixture raceRunner6912FlagOff.json. Koeres KUN i en separat checkout af
// merge-basen (foer kontakten), med raceRunner6912Scenarios.js kopieret ind ved siden af (#7587).
// Genereres aldrig med den nye kode. Kun hashes (hard rule 17).
// Brug (i merge-basens backend/): node lib/__fixtures__/generateRaceRunner6912Golden.mjs <sourceCommit> <out.json>
import { writeFileSync } from "node:fs";
import { computeOffDigests6912 } from "./raceRunner6912Scenarios.js";

const [sourceCommit, outFile] = process.argv.slice(2);
if (!/^[0-9a-f]{40}$/.test(sourceCommit ?? "") || !outFile) throw new Error("brug: <sourceCommit> <out.json>");
const digests = await computeOffDigests6912();
writeFileSync(outFile, `${JSON.stringify({ sourceCommit, note: "#6912: skrevet af merge-basens kode foer kontakten, kun hashes; genereres aldrig med den nye kode.", ...digests }, null, 2)}\n`);
console.log("skrev", outFile);
