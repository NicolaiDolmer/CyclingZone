// Tests for scripts/check-patch-notes-version.js hardening (#2535).
// 1) Opt-out token skal stå ALENE på sin egen linje — en besked der blot
//    CITERER token'en (fx i en anden fejlbesked/postmortem-tekst) må ikke opte ud.
// 2) patch notes-ændringer der ikke rører den PARSEDE versionsliste (samme
//    versioner, samme rækkefølge) skal ikke kræve version-bump.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  parseVersions,
  invalidVersions,
  futureDated,
  hasOptOutToken,
  arraysEqual,
  missingRollout,
  missingFlag,
  missingArea,
} = require("./check-patch-notes-version.js");

test("#8049: nye player-changes kræver et gyldigt område; historiske og interne gør ikke", () => {
  const patches = [
    { version: "2.1", changes: [
      { audience: "player", area: "training" },
      { audience: "player" },
      { audience: "player", area: "other" },
      { audience: "player", area: "Training" },
      { audience: "internal" },
    ] },
    { version: "2.0", changes: [{ audience: "player" }] },
  ];
  assert.deepEqual(missingArea(patches, ["2.0"]), ["2.1#1", "2.1#2", "2.1#3"]);
  assert.deepEqual(missingArea(patches, ["2.1", "2.0"]), []);
});

test("#6014: nye player-changes kræver rollout; historiske og interne gør ikke", () => {
  const patches = [
    { version: "2.1", changes: [
      { audience: "player", rollout: "beta" },
      { audience: "player" },
      { audience: "internal" },
      { audience: "player", rollout: "soon" },
    ] },
    { version: "2.0", changes: [{ audience: "player" }] },
  ];
  assert.deepEqual(missingRollout(patches, ["2.0"]), ["2.1#1", "2.1#3"]);
  assert.deepEqual(missingRollout(patches, ["2.1", "2.0"]), []);
});

test("#6154: nye beta-noter kraever flag; historiske, live og interne gør ikke", () => {
  const patches = [
    { version: "2.1", changes: [
      { audience: "player", rollout: "beta", flag: "k" },
      { audience: "player", rollout: "beta" },
      { audience: "player", stage: "beta" },
      { audience: "player", rollout: "live" },
      { audience: "internal", rollout: "beta" },
    ] },
    { version: "2.0", changes: [{ audience: "player", rollout: "beta" }] },
  ];
  assert.deepEqual(missingFlag(patches, ["2.0"]), ["2.1#1", "2.1#2"]);
  assert.deepEqual(missingFlag(patches, ["2.1", "2.0"]), []);
});

const TOKEN = "[patch-notes-snapshot-ok]";

test("opt-out token alene på sin egen linje tælles", () => {
  const messages = `fix(x): something\n\n${TOKEN}\n`;
  assert.equal(hasOptOutToken(messages, TOKEN), true);
});

test("opt-out token med omkringliggende whitespace på egen linje tælles", () => {
  const messages = `fix(x): something\n\n  ${TOKEN}  \n`;
  assert.equal(hasOptOutToken(messages, TOKEN), true);
});

test("token blot CITERET i en sætning opter IKKE ud", () => {
  const messages =
    `docs: forklar guard-historik\n\n` +
    `Escape-hatch er at tilføje ${TOKEN} til en commit-besked.\n`;
  assert.equal(hasOptOutToken(messages, TOKEN), false);
});

test("token som del af en længere linje (ingen egen linje) opter IKKE ud", () => {
  const messages = `see ${TOKEN} for details`;
  assert.equal(hasOptOutToken(messages, TOKEN), false);
});

test("ingen commit-beskeder → ikke opted out", () => {
  assert.equal(hasOptOutToken("", TOKEN), false);
});

test("parseVersions finder versioner i rækkefølge", () => {
  const content = `
    { version: "1.4.0", title: "x" },
    { version: "1.3.2", title: "y" },
  `;
  assert.deepEqual(parseVersions(content), ["1.4.0", "1.3.2"]);
});

test("arraysEqual: identiske lister af versioner", () => {
  assert.equal(arraysEqual(["1.4.0", "1.3.2"], ["1.4.0", "1.3.2"]), true);
});

test("arraysEqual: forskellig rækkefølge er IKKE identisk", () => {
  assert.equal(arraysEqual(["1.4.0", "1.3.2"], ["1.3.2", "1.4.0"]), false);
});

test("arraysEqual: ny version tilføjet er IKKE identisk", () => {
  assert.equal(arraysEqual(["1.5.0", "1.4.0", "1.3.2"], ["1.4.0", "1.3.2"]), false);
});

test("arraysEqual: tom mod tom er identisk", () => {
  assert.equal(arraysEqual([], []), true);
});

// End-to-end af "versionsliste-identisk"-reglen: en kommentar-/typo-rettelse i
// patch notes (samme versioner, samme rækkefølge, andet indhold ændret)
// skal parse'e til identiske lister, selvom rå fil-indhold differs.
test("tekst-only ændring i en note giver identisk parsed versionsliste", () => {
  const before = `
    // Patch notes
    export const patchNotes = [
      { version: "1.4.0", title: "Feature X" },
      { version: "1.3.2", title: "Fix Y" },
    ];
  `;
  const after = `
    // Patch notes (typo fixed: Featurex -> Feature X)
    export const patchNotes = [
      { version: "1.4.0", title: "Feature X" },
      { version: "1.3.2", title: "Fix Y" },
    ];
  `;
  assert.deepEqual(parseVersions(before), parseVersions(after));
  assert.equal(arraysEqual(parseVersions(before), parseVersions(after)), true);
});

test("ny top-entry ændrer parsed versionsliste (bump stadig krævet)", () => {
  const before = `
    { version: "1.4.0", title: "Feature X" },
    { version: "1.3.2", title: "Fix Y" },
  `;
  const after = `
    { version: "1.5.0", title: "Feature Z" },
    { version: "1.4.0", title: "Feature X" },
    { version: "1.3.2", title: "Fix Y" },
  `;
  assert.equal(arraysEqual(parseVersions(before), parseVersions(after)), false);
});

test("re-ordering uden ny version ændrer parsed versionsliste (bump stadig krævet)", () => {
  const before = `
    { version: "1.4.0", title: "Feature X" },
    { version: "1.3.2", title: "Fix Y" },
  `;
  const after = `
    { version: "1.3.2", title: "Fix Y" },
    { version: "1.4.0", title: "Feature X" },
  `;
  assert.equal(arraysEqual(parseVersions(before), parseVersions(after)), false);
});

// #3773 — dato-guarden. Fire noter (7.117, 7.121, 7.126, 7.127) gik live med en
// dato én dag ude i fremtiden, fordi datoen blev udledt af et dokument i stedet
// for målt. Guarden skal fange præcis dét mønster.
const {
  parseDatedVersions,
  todayInCopenhagen,
} = require("./check-patch-notes-version.js");

test("parseDatedVersions læser version og dato som par", () => {
  const content = `
    { "version": "7.129", "date": "2026-08-14", "label": "Beta" },
    { "version": "7.128", "date": "2026-08-14", "label": "Beta" }
  `;
  assert.deepEqual(parseDatedVersions(content), [
    { version: "7.129", date: "2026-08-14" },
    { version: "7.128", date: "2026-08-14" },
  ]);
});

test("en note dateret i morgen fanges som fremtidig", () => {
  const today = todayInCopenhagen();
  const tomorrow = new Date(`${today}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const stamp = tomorrow.toISOString().slice(0, 10);
  const entries = parseDatedVersions(`{ "version": "9.99", "date": "${stamp}" }`);
  assert.equal(entries.filter((entry) => entry.date > today).length, 1);
});

test("en note dateret i dag eller tidligere er i orden", () => {
  const today = todayInCopenhagen();
  const entries = parseDatedVersions(
    `{ "version": "9.98", "date": "${today}" }, { "version": "9.97", "date": "2026-01-01" }`
  );
  assert.equal(entries.filter((entry) => entry.date > today).length, 0);
});

test("todayInCopenhagen giver en ISO-dato, ikke UTC-formatteret tekst", () => {
  assert.match(todayInCopenhagen(), /^\d{4}-\d{2}-\d{2}$/);
});

// #8346: ventende fragmenter valideres af den required vagt med samme regler som en ny post.
function runGuardIn(fragments, { released = { "1.2.json": '{\n  "version": "1.2",\n  "date": "2026-01-02",\n  "changes": []\n}\n' } } = {}) {
  const { spawnSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "patch-notes-fragment-guard-"));
  const git = (...args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "test");
    fs.mkdirSync(path.join(dir, "frontend/src/data/patch-notes/pending"), { recursive: true });
    fs.mkdirSync(path.join(dir, "frontend/src/data/patch-notes/released"), { recursive: true });
    for (const [name, text] of Object.entries(released)) {
      fs.writeFileSync(path.join(dir, "frontend/src/data/patch-notes/released", name), text);
    }
    git("add", ".");
    git("-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "base");
    for (const [name, data] of Object.entries(fragments)) {
      fs.writeFileSync(path.join(dir, "frontend/src/data/patch-notes/pending", name), JSON.stringify(data));
    }
    return spawnSync(process.execPath, [path.join(__dirname, "check-patch-notes-version.js")], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, PATCH_NOTES_BASE_REF: "HEAD", GITHUB_EVENT_NAME: "pull_request" },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const goodChange = {
  category: "fixed", audience: "player", rollout: "live", topic: "Calendar", area: "races",
  en: { title: "Each race once", body: "The calendar shows each race once." },
  da: { title: "Hvert løb én gang", body: "Kalenderen viser hvert løb én gang." },
  refs: [5841],
};

test("#8346: et gyldigt fragment består vagten og tælles som pending", () => {
  const res = runGuardIn({ "5841-each-race-once.json": { changes: [goodChange] } });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /1 pending fragment\(s\)/);
});

test("#8346: fragment med version, uden rollout eller med em-dash fejler vagten", () => {
  const res = runGuardIn({
    "1-has-version.json": { version: "1.3", changes: [goodChange] },
    "2-no-rollout.json": { changes: [{ ...goodChange, rollout: undefined }] },
    "3-em-dash.json": { changes: [{ ...goodChange, en: { title: "A — B", body: "Body." } }] },
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /1-has-version\.json: "version" gives ved merge/);
  assert.match(res.stderr, /2-no-rollout\.json: fejler missingRollout/);
  assert.match(res.stderr, /em-dash: .*3-em-dash\.json/);
});

// #8049 + #8346 mødes her: en ny spillervendt note skal have et gyldigt område, også når den
// ligger som fragment. `missingArea` samles op af fragment-vagten fordi den hedder missing*.
test("#8049: et fragment uden gyldigt område fejler vagten; med område består det", () => {
  const noArea = runGuardIn({ "8049-no-area.json": { changes: [{ ...goodChange, area: undefined }] } });
  assert.equal(noArea.status, 1);
  assert.match(noArea.stderr, /8049-no-area\.json: fejler missingArea/);

  const badArea = runGuardIn({ "8049-bad-area.json": { changes: [{ ...goodChange, area: "other" }] } });
  assert.equal(badArea.status, 1, "\"other\" er reserven og kan ikke skrives af en redaktør");
  assert.match(badArea.stderr, /8049-bad-area\.json: fejler missingArea/);

  const internal = runGuardIn({ "8049-internal.json": { changes: [{ ...goodChange, audience: "internal", area: undefined }] } });
  assert.equal(internal.status, 0, internal.stderr);

  const ok = runGuardIn({ "8049-area.json": { changes: [goodChange] } });
  assert.equal(ok.status, 0, ok.stderr);
});

test("#8049: fragmentets område overlever nummereringen (hele posten skrives til released/)", async () => {
  const { validateFragment } = await import(require("node:url").pathToFileURL(path.join(__dirname, "patch-notes-number.mjs")).href);
  const { data, errors } = validateFragment("8049-area.json", JSON.stringify({ changes: [goodChange] }));
  assert.deepEqual(errors, []);
  assert.equal(data.changes[0].area, "races");
});

// #4308: en ødelagt eller forkert navngivet fil i released/ stopper vagten med filens navn.
test("en ugyldig fil i released/ fejler vagten med filnavnet", () => {
  const broken = runGuardIn({}, { released: { "1.2.json": '{ "version": "1.2", ' } });
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /1\.2\.json: invalid JSON/);
  const misnamed = runGuardIn({}, { released: { "1.3.json": '{ "version": "1.2", "date": "2026-01-02", "changes": [] }' } });
  assert.equal(misnamed.status, 1);
  assert.match(misnamed.stderr, /file name must be 1\.2\.json/);
});

test("en note dateret i fremtiden i released/ fejler vagten", () => {
  const res = runGuardIn({}, { released: { "1.2.json": '{ "version": "1.2", "date": "2999-01-01", "changes": [] }' } });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /dated in the future/);
});

test("#8346: version og dato læses fra objekterne, også 7.638.0.1 og dato før version", () => {
  const patches = [
    { date: "2099-01-01", version: "7.639" },
    { version: "7.638.0.1", date: "2099-01-02" },
    { version: "7.637", date: "2026-12-01" },
  ];
  assert.deepEqual(invalidVersions(patches), ["7.638.0.1"]);
  assert.deepEqual(futureDated(patches, "2026-12-18").map(e => e.version), ["7.639", "7.638.0.1"]);
  assert.deepEqual(futureDated([{ version: "7.1", date: "18/12" }], "2026-12-18").map(e => e.version), ["7.1"], "ugyldig dato fanges også");
  assert.deepEqual(invalidVersions([{ version: "7.1" }, { version: "7.1.2" }]), []);
});
