// Engangsmåling til #8419. Må ikke merges.
import { readFileSync } from "node:fs";
const rows = readFileSync("measure-raw.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !["interrupted", "skipped"].includes(r.status) && r.net?.length > 1);
const docs = (r) => r.net.filter((x) => x.includes(" DOKUMENT ")).length;
const extra = rows.filter((r) => docs(r) > r.ventet);
const count = (list) => { const c = {}; for (const x of list) c[x] = (c[x] ?? 0) + 1; return JSON.stringify(c); };
const reloads = rows.flatMap((r) => r.side.filter((e) => e.kind === "GENINDLAES"));
console.log(`#### ${rows.length} gennemløb ${count(rows.map((r) => r.status))}, dokumenter ${count(rows.map(docs))}, ekstra genindlæsning i ${extra.length}`);
console.log(`bedt om af: ${count(reloads.map((e) => e.af))}; ekstra uden logget afsender: ${extra.filter((r) => !r.side.some((e) => e.kind === "GENINDLAES")).length}`);
console.log(`afgørelse, der førte til genindlæsning: ${count(rows.flatMap((r) => r.side.filter((e, i) => e.kind === "AFGOER" && e.denne !== "recovered" && r.side.slice(i).some((x) => x.doc === e.doc && x.kind === "GENINDLAES")).map((e) => `${e.fra} nr=${e.nr} denne=${e.denne} meldinger=${e.meldinger} filer=${r.side.filter((x) => x.kind === "IMPORT-FEJL" && x.doc === e.doc && x.id === e.id).map((x) => `${x.fil}/${x.via}`).join("+") || "ukendt"}`)))}`);
const ev = rows.flatMap((r) => r.side.filter((e) => e.kind === "HAENDELSE vite:preloadError").map((e) => {
  const owner = r.side.find((x) => x.kind === "IMPORT-FEJL" && x.doc === e.doc && x.id === e.id)?.ejer;
  return `${e.fremmed ? "fremmed" : "egen"} hændelse, importen hører til ${owner === undefined ? "ukendt side" : owner === e.doc ? "samme side" : "den gamle side"}`;
}));
console.log(`HÆNDELSER: ${count(ev)}; set bort fra: ${rows.reduce((n, r) => n + r.side.filter((e) => e.kind === "FREMMED").length, 0)}, i ${rows.filter((r) => r.side.some((e) => e.kind === "FREMMED")).length} gennemløb`);
console.log(`FORLADT SIDE STOPPET: ${count(rows.flatMap((r) => r.side.filter((e) => e.kind === "FORLADT").map((e) => `${e.hvor}${e.kunOsDerStopper ? " (kun det nye tjek stoppede den)" : ""}`)))}`);
const double = rows.flatMap((r) => { const c = {}; for (const e of r.side) if (e.kind.startsWith("HAENDELSE") && e.id) (c[`${e.doc}:${e.id}`] ??= []).push(e.kind.slice(10)); return Object.values(c).filter((x) => x.length > 1).map((x) => x.join("+")); });
console.log(`samme fejl, flere hændelser: ${count(double)}`);
for (const r of [...rows.filter((x) => x.status !== "passed"), ...extra.filter((x) => x.status === "passed")]) {
  const t0 = Number(r.net[0].split(" ")[0]);
  // Sidens ur har et andet nulpunkt end prøvens; første START sættes til første dokument.
  const skew = t0 - (r.side.find((e) => e.kind === "START")?.t ?? t0);
  const lines = [...r.net.map((x) => { const [t, ...rest] = x.split(" "); return [Number(t), `NET ${rest.join(" ")}`]; }), ...r.side.map(({ t, kind, ...data }) => [t + skew, `${kind} ${JSON.stringify(data)}`])].sort((a, b) => a[0] - b[0]);
  if (r.status === "passed" && (globalThis.shown = (globalThis.shown ?? 0) + 1) > 12) continue;
  console.log(`\n-- nr ${r.nr} ${r.status} dokumenter=${docs(r)} ${r.fejl.join(" | ").replace(/\s+/g, " ").slice(0, 700)}`);
  for (const [t, text] of lines) console.log(`   +${t - t0} ${text.slice(0, 700)}`);
}
