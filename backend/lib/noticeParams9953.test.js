// #9953: a message is translated from its code and params in the reader's own language. A param that carries
// finished text (a label, a summary, a headline) stays in the language it was written in. Send a key instead:
// `planLabelKey: "planLabel.3yr"` becomes {planLabel} in the template.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const BACKEND = join(import.meta.dirname, "..");
const LOCALES = join(BACKEND, "..", "frontend", "public", "locales");
const LANGUAGES = ["en", "da", "es", "fr", "nl"];
// A param NAMED like finished text ({ summary }, headline: x, goalLabel: y), or a value read from such a field.
const READY_NAME = /[{,]\s*(?:headline|summary|sentence|\w*Label)\s*(?=[:,}])/;
const READY_TEXT = /[\w)\]]\??\.?(?:\.|_)(?:label|headline|summary|description|text|sentence)\b/;

const sources = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  if (entry.isDirectory()) return ["node_modules", "__fixtures__", "testUtils", "testdb"].includes(entry.name) ? [] : sources(join(dir, entry.name));
  return /\.(js|ts)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [join(dir, entry.name)] : [];
});

/** The object literal(s) right after `messageParams:` / `titleParams:`, up to the end of that property. */
function paramBlocks(source) {
  return [...source.matchAll(/\b(?:messageParams|titleParams)\s*[:=]/g)].map(({ index }) => {
    let depth = 0;
    for (let i = index; i < source.length; i += 1) {
      if ("{([".includes(source[i])) depth += 1;
      else if ("})]".includes(source[i])) depth -= 1;
      if (depth < 0 || (depth === 0 && ",;".includes(source[i]))) return source.slice(index, i);
    }
    return source.slice(index);
  });
}

test("#9953: no message param carries ready-made text", () => {
  const found = [...["lib", "routes", "scripts"].flatMap((dir) => sources(join(BACKEND, dir))), join(BACKEND, "cron.js")].flatMap((file) =>
    paramBlocks(readFileSync(file, "utf8")).flatMap((block) => [READY_TEXT, READY_NAME].map((rule) => block.match(rule)?.[0]).filter(Boolean).map((hit) => `${file}: ${hit}`)));
  assert.deepEqual(found, []);
});

test("#9953: the check itself catches the old shape", () => {
  const [block] = paramBlocks("messageParams: { satisfaction, summary: feedback.summary, days: count(a, b) }, other: x.label");
  assert.match(block, READY_TEXT);
  assert.doesNotMatch(block, /other/);
  assert.match(paramBlocks("messageParams: a ? { chairmanLabel: info.new_chairman_label } : {},")[0], READY_TEXT);
  assert.match(paramBlocks("messageParams: { satisfaction, summary },")[0], READY_NAME);
  assert.match(paramBlocks("messageParams: { goalLabel: text },")[0], READY_NAME);
  assert.doesNotMatch(paramBlocks("messageParams: { goalLabelKey: goal.labelKey },")[0], READY_NAME);
});

for (const language of LANGUAGES) {
  test(`#9953 ${language}: old board messages leave the Danish text out, and the chairman's role has the page's name`, () => {
    const read = (name) => JSON.parse(readFileSync(join(LOCALES, language, name), "utf8"));
    const { notif } = read("backendMessages.json");
    const board = read("board.json").archetypes;
    const templates = JSON.stringify([notif.boardPlanExpired, notif.boardMidReview, notif.boardSeasonReport, notif.boardChairmanReplaced.messageWithName]);
    assert.doesNotMatch(templates, /\{(headline|summary|chairmanLabel)\}/);
    assert.deepEqual(notif.boardArchetype, Object.fromEntries(Object.entries(board).map(([key, { label }]) => [key, label])));
    assert.match(notif.boardChairmanReplaced.messageWithRole, /\{chairmanName\} \(\{chairmanLabel\}\)/);
  });
}
