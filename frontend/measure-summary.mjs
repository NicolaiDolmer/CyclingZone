// Engangsmåling til #8419. Må ikke merges.
import { readFileSync } from "node:fs";
for (const file of process.argv.slice(2)) {
  const rows = readFileSync(file, "utf8").split("\n").filter((line) => line.includes("@@@ {")).flatMap((line) => {
    try { return [JSON.parse(line.slice(line.indexOf("{")))]; } catch { return []; }
  }).filter((row) => row.status !== "interrupted" && row.status !== "skipped");
  const last = (row) => {
    // "to" åbner planlægningen to gange; kun det, der sker efter den sidste ønskede åbning, tæller.
    const docs = row.forloeb.flatMap((text, i) => (text.startsWith("DOK") ? [i] : []));
    const wanted = { "maaling en a": 1, "maaling roli": 2 }[row.arm] ?? 3;
    return { extra: docs.length - wanted, tail: row.forloeb.slice(docs[wanted - 1] ?? 0) };
  };
  const reloads = rows.filter((row) => last(row).extra > 0);
  const names = {};
  for (const row of rows) for (const text of last(row).tail) {
    if (!/^(FEJL|OK) /.test(text)) continue;
    const key = text.replace(/ \+\d+$/, "");
    names[key] = (names[key] ?? 0) + 1;
  }
  const status = {};
  for (const row of rows) status[row.status] = (status[row.status] ?? 0) + 1;
  console.log(`\n#### ${file}: ${rows.length} gennemløb, ${JSON.stringify(status)}, ekstra genindlæsning i ${reloads.length}`);
  for (const [key, count] of Object.entries(names).sort((a, b) => b[1] - a[1])) console.log(`  ${count} x ${key}`);
  for (const row of [...reloads, ...rows].slice(0, 6)) console.log("  eks", JSON.stringify(row).slice(0, 900));
}
