import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  TEMPLATE_TYPES,
  buildWelcomeEmail,
  buildDay1Email,
  buildRaceDigestEmail,
  buildWinbackEmail,
  buildS5LaunchEmail,
  buildSeasonSignupReminderEmail,
  buildLoopEmail,
} from "./emailTemplates.js";
import { WORDMARK_FILENAME } from "./emailWordmarkAsset.js";

const EM_DASH = "—";
const UNSUB_URL = "https://cyclingzone.org/api/email/unsubscribe?token=abc.def";
const DISCORD_URL = "https://discord.gg/ykysBrWUyC";
const WORDMARK_URL = `https://cyclingzone.org/brand/${WORDMARK_FILENAME}`;
const NAVY = "#1B2A4A";
const GOLD = "#C9A227";

// Escapes a literal string for use inside a RegExp (not a URL/host check -
// this only builds an exact-match pattern for fixture assertions below).
function escapeRegExp(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function assertNoEmDash(template, label) {
  assert.ok(!template.subject.includes(EM_DASH), `${label} subject has no em-dash`);
  assert.ok(!template.html.includes(EM_DASH), `${label} html has no em-dash`);
  assert.ok(!template.text.includes(EM_DASH), `${label} text has no em-dash`);
}

function assertHasUnsubscribeLink(template) {
  assert.ok(template.html.includes(UNSUB_URL), "html contains the unsubscribe URL");
  assert.ok(template.text.includes(UNSUB_URL), "text contains the unsubscribe URL");
}

// #2853 v2: signature + Discord CTA are rendered by the shared wrapHtml/
// wrapText for EVERY template, not per-template copy — assert them once here
// and reuse across all three templates' tests instead of repeating.
function assertHasSharedFooter(template) {
  assert.ok(template.html.includes("Dolmer, Cycling Zone"), "html signed by Dolmer");
  assert.ok(template.text.includes("Dolmer, Cycling Zone"), "text signed by Dolmer");
  assert.ok(template.html.includes("Come say hi on Discord, I read everything."), "html has the Discord line");
  assert.ok(template.text.includes("Come say hi on Discord, I read everything."), "text has the Discord line");
  assert.match(
    template.html,
    new RegExp(`href="${escapeRegExp(DISCORD_URL)}"`),
    "html links to Discord",
  );
  assert.match(
    template.text,
    new RegExp(`:\\s${escapeRegExp(DISCORD_URL)}(?:\\s|$)`),
    "text links to Discord",
  );
}

test("TEMPLATE_TYPES lists the loop email types plus winback (#2760)", () => {
  assert.deepEqual(TEMPLATE_TYPES, ["welcome", "day1", "race_digest", "winback"]);
});

// ─── welcome ────────────────────────────────────────────────────────────────

test("welcome email: subject, dashboard link, unsubscribe link, shared footer, no em-dash", () => {
  const t = buildWelcomeEmail({ teamName: "Team Velodrome", unsubscribeUrl: UNSUB_URL });
  assert.equal(t.subject, "Your team is on the start line");
  assert.ok(t.html.includes("Team Velodrome"));
  assert.ok(t.html.includes("https://cyclingzone.org/dashboard"));
  assert.ok(t.text.includes("https://cyclingzone.org/dashboard"));
  assertHasUnsubscribeLink(t);
  assertHasSharedFooter(t);
  assertNoEmDash(t, "welcome");
});

test("welcome email falls back gracefully when teamName is missing", () => {
  const t = buildWelcomeEmail({ teamName: null, unsubscribeUrl: UNSUB_URL });
  assert.ok(t.html.includes("your team"));
  assert.ok(!t.html.includes("null"));
});

test("welcome email renders the three numbered steps as table rows, not a bare <ol>", () => {
  const t = buildWelcomeEmail({ teamName: "Team Velodrome", unsubscribeUrl: UNSUB_URL });
  assert.ok(!t.html.includes("<ol"), "steps are table rows per the locked layout, not a list");
  assert.ok(t.html.includes("Bid on a rider you like"));
  assert.ok(t.html.includes("Sign a young rider"));
  assert.ok(t.html.includes("Training and lineup"));
  assert.ok(t.text.includes("1. Bid on a rider you like"));
  assert.ok(t.text.includes("2. Sign a young rider"));
  assert.ok(t.text.includes("3. Training and lineup"));
});

test("welcome email band shows the wordmark image and the START LINE eyebrow", () => {
  const t = buildWelcomeEmail({ teamName: "T", unsubscribeUrl: UNSUB_URL });
  assert.ok(t.html.includes("START LINE"));
  assert.ok(
    t.html.includes(`src="${WORDMARK_URL}"`),
    "band uses the hosted brand wordmark PNG, not a system-font text logotype",
  );
  assert.ok(!t.html.includes(">ZONE<"), "the old text wordmark span is gone");
});

// ─── day1 ───────────────────────────────────────────────────────────────────

test("day1 email (hasResults=true): subject, dashboard link, unsubscribe link, shared footer, no em-dash", () => {
  const t = buildDay1Email({ teamName: "Team Velodrome", hasResults: true, unsubscribeUrl: UNSUB_URL });
  assert.equal(t.subject, "Day 1: your riders have already raced");
  assert.ok(t.html.includes("Team Velodrome"));
  assert.ok(t.html.includes("raced while you were away"));
  assert.match(t.html, /href="https:\/\/cyclingzone\.org\/dashboard\?utm_source=email&amp;utm_medium=day1&amp;utm_campaign=day1"/);
  assertHasUnsubscribeLink(t);
  assertHasSharedFooter(t);
  assertNoEmDash(t, "day1 hasResults=true");
});

test("day1 email (hasResults=false): truthful variant, no invented results claim, no em-dash", () => {
  const t = buildDay1Email({ teamName: "Team Velodrome", hasResults: false, unsubscribeUrl: UNSUB_URL });
  assert.equal(t.subject, "Day 1: your first race is on the calendar");
  assert.ok(t.html.includes("Team Velodrome"));
  assert.ok(!t.html.includes("raced while you were away"), "must not claim results exist when they don't");
  assert.ok(!t.text.includes("raced while you were away"));
  assert.ok(t.html.includes("on the calendar"));
  // Pin selve href'en, ikke bare en delstreng et vilkårligt sted i mailen:
  // includes("https://cyclingzone.org/dashboard") ville også passere hvis
  // URL'en kun stod som brødtekst, eller hvis CTA'en pegede på
  // https://cyclingzone.org/dashboard.angriber.dk. (CodeQL
  // js/incomplete-url-substring-sanitization flagede præcis det mønster.)
  assert.match(t.html, /href="https:\/\/cyclingzone\.org\/dashboard\?utm_source=email&amp;utm_medium=day1&amp;utm_campaign=day1"/);
  assertHasUnsubscribeLink(t);
  assertNoEmDash(t, "day1 hasResults=false");
});

test("day1 email no longer accepts a per-race deep link (#2853 v2 dropped #3310/#3912): CTA is always the dashboard", () => {
  const t = buildDay1Email({
    teamName: "Team X",
    hasResults: true,
    latestRaceId: "race-42", // ignored — extra unused arg, must not change the CTA
    latestStageNumber: 3,
    unsubscribeUrl: UNSUB_URL,
  });
  assert.match(t.html, /href="https:\/\/cyclingzone\.org\/dashboard\?utm_source=email&amp;utm_medium=day1&amp;utm_campaign=day1"/);
  assert.ok(!t.html.includes("/races/"));
});

// ─── day1, season pause (#8681) ─────────────────────────────────────────────
// The copy below is the owner-approved text of 4/12, word for word, from
// https://github.com/NicolaiDolmer/CyclingZone/issues/8681#issuecomment-7409048591
// with {team}/{hold} and {date}/{dato} as its only placeholders. These tests
// pin it: a reworded sentence fails here before it reaches a player.
const PAUSE_COPY = {
  en: {
    subject: "Day 1: the next season starts on {date}",
    body: "{team} is ready. The next season starts on {date}, and your first race shows up on your dashboard as soon as it is on the calendar. Until then your riders train every day, and it counts toward the new season. Today: check the auctions closing tonight and build the squad you want to start with.",
    unknownSentence: "Your first race shows up on your dashboard as soon as it is on the calendar.",
    datedSentence: "The next season starts on {date}, and your first race shows up on your dashboard as soon as it is on the calendar.",
    // "samme emne uden dato" in the owner's comment: the approved subject with its date clause removed.
    unknownSubject: "Day 1: the next season starts",
    date: "Monday, January 4",
  },
  da: {
    subject: "Dag 1: næste sæson starter {dato}",
    body: "{hold} er klar. Næste sæson starter {dato}, og dit første løb dukker op på dit dashboard, så snart det er sat i kalenderen. Indtil da træner dine ryttere hver dag, og det tæller med i den nye sæson. I dag: tjek de auktioner, der lukker i aften, og byg den trup, du vil starte med.",
    unknownSentence: "Dit første løb dukker op på dit dashboard, så snart det er sat i kalenderen.",
    datedSentence: "Næste sæson starter {dato}, og dit første løb dukker op på dit dashboard, så snart det er sat i kalenderen.",
    unknownSubject: "Dag 1: næste sæson starter",
    date: "mandag 4. januar",
  },
};
const PAUSE_SEASON_START = "2027-01-04"; // a Monday

function fillPause(template, team, date) {
  return template.replace(/\{team\}|\{hold\}/g, team).replace(/\{date\}|\{dato\}/g, date);
}

// The body paragraph of a day1 mail in the plain-text part: greeting, body, CTA line, ...
function day1BodyText(template) {
  return template.text.split("\n\n")[1];
}

test("day1 season pause, known date: the owner-approved subject and text word for word, EN and DA", () => {
  for (const language of ["en", "da"]) {
    const copy = PAUSE_COPY[language];
    const t = buildDay1Email({
      teamName: "Team Velodrome", hasResults: false, seasonPause: true, nextSeasonStart: PAUSE_SEASON_START,
      unsubscribeUrl: UNSUB_URL, language,
    });
    assert.equal(t.subject, fillPause(copy.subject, "Team Velodrome", copy.date), `${language}: subject`);
    const body = fillPause(copy.body, "Team Velodrome", copy.date);
    assert.equal(day1BodyText(t), body, `${language}: plain-text body`);
    assert.ok(t.html.includes(`<p style="margin:0 0 16px;">${body}</p>`), `${language}: html body`);
    assert.match(t.html, /href="https:\/\/cyclingzone\.org\/dashboard\?utm_source=email&amp;utm_medium=day1&amp;utm_campaign=day1"/);
    assertHasUnsubscribeLink(t);
    assertNoEmDash(t, `day1 pause ${language}`);
  }
});

test("day1 season pause, unknown date: the second sentence and the subject lose the date, nothing else changes, EN and DA", () => {
  for (const language of ["en", "da"]) {
    const copy = PAUSE_COPY[language];
    const dated = fillPause(copy.body, "Team Velodrome", copy.date);
    const expected = dated.replace(fillPause(copy.datedSentence, "Team Velodrome", copy.date), copy.unknownSentence);
    assert.notEqual(expected, dated, `${language}: the fixture really swaps the second sentence`);
    for (const nextSeasonStart of [null, undefined, "", "not a date"]) {
      const t = buildDay1Email({
        teamName: "Team Velodrome", hasResults: false, seasonPause: true, nextSeasonStart,
        unsubscribeUrl: UNSUB_URL, language,
      });
      assert.equal(t.subject, copy.unknownSubject, `${language} ${String(nextSeasonStart)}: subject`);
      assert.equal(day1BodyText(t), expected, `${language} ${String(nextSeasonStart)}: plain-text body`);
      assert.ok(t.html.includes(`<p style="margin:0 0 16px;">${expected}</p>`), `${language}: html body`);
      assert.ok(!/\d/.test(day1BodyText(t)), `${language}: no date left in the body`);
      assertNoEmDash(t, `day1 pause unknown date ${language}`);
    }
  }
});

test("day1 season pause never claims a race is on the calendar, and keeps the day-1 shell (eyebrow, button, footer)", () => {
  const en = buildDay1Email({ teamName: "Team Velodrome", hasResults: false, seasonPause: true, nextSeasonStart: PAUSE_SEASON_START, unsubscribeUrl: UNSUB_URL });
  assert.ok(!en.html.includes("first race is on the calendar and runs by itself"));
  assert.ok(!en.html.includes("raced while you were away"));
  assert.ok(en.html.includes(">DAY 1<"), "same eyebrow as the other day-1 mails");
  assert.ok(en.html.includes(">Open your dashboard<"), "button unchanged");
  assertHasSharedFooter(en);

  const da = buildDay1Email({ teamName: "Team Velodrome", hasResults: false, seasonPause: true, nextSeasonStart: PAUSE_SEASON_START, unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.ok(!da.html.includes("første løb er på kalenderen"));
  assert.ok(da.html.includes(">DAG 1<"));
  assert.ok(da.html.includes(">Åbn dit dashboard<"), "button unchanged (DA)");
  assertNoEnglishResidue(da);
  const daUnknown = buildDay1Email({ teamName: "Team Velodrome", hasResults: false, seasonPause: true, unsubscribeUrl: UNSUB_URL, language: "da" });
  assertNoEnglishResidue(daUnknown);
});

test("day1: a team with results gets the results mail even in a season pause", () => {
  for (const language of ["en", "da"]) {
    const base = { teamName: "Team Velodrome", hasResults: true, unsubscribeUrl: UNSUB_URL, language };
    assert.deepEqual(
      buildDay1Email({ ...base, seasonPause: true, nextSeasonStart: PAUSE_SEASON_START }),
      buildDay1Email(base),
      `${language}: seasonPause changes nothing when hasResults is true`,
    );
  }
});

test("day1 outside a season pause is unchanged: seasonPause false or left out renders the same mail as before", () => {
  for (const language of ["en", "da"]) {
    const base = { teamName: "Team Velodrome", hasResults: false, unsubscribeUrl: UNSUB_URL, language };
    const before = buildDay1Email(base);
    assert.deepEqual(buildDay1Email({ ...base, seasonPause: false }), before);
    // A known season start alone is not a pause: the caller decides seasonPause.
    assert.deepEqual(buildDay1Email({ ...base, seasonPause: false, nextSeasonStart: PAUSE_SEASON_START }), before);
  }
  assert.equal(buildDay1Email({ teamName: "T", hasResults: false, unsubscribeUrl: UNSUB_URL }).subject, "Day 1: your first race is on the calendar");
});

test("day1 season pause: the season start is a calendar date, read in UTC whatever its form", () => {
  const subjectFor = (nextSeasonStart, language) =>
    buildDay1Email({ teamName: "T", hasResults: false, seasonPause: true, nextSeasonStart, unsubscribeUrl: UNSUB_URL, language }).subject;
  assert.equal(subjectFor("2027-01-04"), "Day 1: the next season starts on Monday, January 4");
  assert.equal(subjectFor("2027-01-04T00:00:00+00:00"), "Day 1: the next season starts on Monday, January 4");
  assert.equal(subjectFor("2027-01-04T23:30:00Z"), "Day 1: the next season starts on Monday, January 4");
  assert.equal(subjectFor("2027-03-28", "da"), "Dag 1: næste sæson starter søndag 28. marts");
  // Any language but "da" reads the English copy and the English date.
  assert.equal(subjectFor("2027-01-04", "fr"), "Day 1: the next season starts on Monday, January 4");
});

test("day1 season pause escapes the team name in html and falls back when it is missing", () => {
  const t = buildDay1Email({ teamName: `<b>Team & "Co"</b>`, hasResults: false, seasonPause: true, nextSeasonStart: PAUSE_SEASON_START, unsubscribeUrl: UNSUB_URL });
  assert.ok(t.html.includes("&lt;b&gt;Team &amp; &quot;Co&quot;&lt;/b&gt; is ready."));
  assert.ok(!t.html.includes("<b>Team"));
  assert.ok(day1BodyText(t).startsWith(`<b>Team & "Co"</b> is ready.`), "plain text keeps the raw name");

  const noName = buildDay1Email({ teamName: "", hasResults: false, seasonPause: true, unsubscribeUrl: UNSUB_URL });
  assert.ok(day1BodyText(noName).startsWith("Your team is ready."));
  const noNameDa = buildDay1Email({ teamName: "", hasResults: false, seasonPause: true, unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.ok(day1BodyText(noNameDa).startsWith("Dit hold er klar."));
});

test("buildLoopEmail passes the season pause through to the day1 mail", () => {
  const args = { teamName: "T", hasResults: false, seasonPause: true, nextSeasonStart: PAUSE_SEASON_START, unsubscribeUrl: UNSUB_URL };
  assert.deepEqual(buildLoopEmail("day1", args), buildDay1Email(args));
});

// ─── race_digest ────────────────────────────────────────────────────────────

test("race_digest email: subject includes team name, results link, unsubscribe link, shared footer, no em-dash", () => {
  const t = buildRaceDigestEmail({
    teamName: "Team Velodrome",
    results: [
      { riderName: "Jonas Vingegaard", rank: 3, raceName: "Vuelta a Andalucia" },
      { riderName: "Wout van Aert-ish", rank: 1, raceName: "GP Sample" },
    ],
    unsubscribeUrl: UNSUB_URL,
  });
  assert.equal(t.subject, "Team Velodrome raced while you were away");
  assert.ok(t.html.includes("Best results since your last visit"));
  assert.ok(t.html.includes("Jonas Vingegaard"));
  assert.ok(t.html.includes("rank 3"));
  assert.ok(t.html.includes("Vuelta a Andalucia"));
  assert.ok(t.html.includes("https://cyclingzone.org/resultater"));
  assertHasUnsubscribeLink(t);
  assertHasSharedFooter(t);
  assertNoEmDash(t, "race_digest");
});

test("race_digest email falls back to a generic subject/name when teamName is missing", () => {
  const t = buildRaceDigestEmail({ teamName: null, results: [{ riderName: "R", rank: 1, raceName: "Race" }], unsubscribeUrl: UNSUB_URL });
  assert.equal(t.subject, "Your team raced while you were away");
  assert.ok(!t.html.includes("null"));
});

test("race_digest email is purely data-driven: no results produces a generic (not invented) line", () => {
  const t = buildRaceDigestEmail({ teamName: "Team Velodrome", results: [], unsubscribeUrl: UNSUB_URL });
  assert.ok(t.html.includes("results since your last visit are ready"));
  assert.ok(!/rank \d/.test(t.html), "no invented rank when there are no results");
});

test("race_digest email escapes rider/race names (no HTML injection from race_results data)", () => {
  const t = buildRaceDigestEmail({
    teamName: "Team <script>",
    results: [{ riderName: "<b>Rider</b>", rank: 1, raceName: "<i>Race</i>" }],
    unsubscribeUrl: UNSUB_URL,
  });
  assert.ok(!t.html.includes("<script>"));
  assert.ok(!t.html.includes("<b>Rider</b>"));
  assert.ok(t.html.includes("&lt;b&gt;Rider&lt;/b&gt;"));
});

test("race_digest email no longer renders a #3399 narrative headline (#2853 v2 dropped it): an ignored headline arg changes nothing", () => {
  const t = buildRaceDigestEmail({
    teamName: "Team Velodrome",
    results: [{ riderName: "Krogh", rank: 1, raceName: "GP Sample" }],
    headline: "Krogh takes the sprint", // ignored — extra unused arg
    unsubscribeUrl: UNSUB_URL,
  });
  assert.ok(!t.html.includes("Krogh takes the sprint"));
  assert.ok(!t.html.includes("Your best moment"));
});

// ─── winback (#2760) ────────────────────────────────────────────────────────
// Copy locked verbatim 22/9 against docs/drafts/2026-09-22-winback-mail.md
// (owner-approved comment on #2760). daysSinceLastSeen is still accepted
// (callers keep passing it) but is no longer rendered -- the status line
// reads the same for every manager regardless of how long they were away.

test("winback email: subject, opening line, rank/pool, bullets, CTA, dashboard link, unsubscribe link, shared footer, no em-dash", () => {
  const t = buildWinbackEmail({
    teamName: "Team Velodrome",
    daysSinceLastSeen: 45,
    rankInDivision: 4,
    poolLabel: "D3 Pool A",
    unsubscribeUrl: UNSUB_URL,
  });
  assert.equal(t.subject, "We missed you. Season 4 starts 28 September.");
  assert.ok(t.html.includes("Team Velodrome is still yours, exactly as you left it."));
  assert.ok(t.html.includes("and currently sits 4th in D3 Pool A."));
  assert.ok(t.text.includes("and currently sits 4th in D3 Pool A."));
  assert.ok(t.html.includes("<strong>Training has been rebuilt for season 4.</strong>"));
  assert.ok(t.html.includes("<strong>A real board arrives with season 4.</strong>"));
  assert.ok(t.html.includes("<strong>A new race engine arrives with season 4.</strong>"));
  assert.ok(t.html.includes("Season 4 starts 28 September."));
  assert.ok(t.html.includes(">Go to your team<"));
  assert.ok(t.text.includes("Go to your team: https://cyclingzone.org/dashboard"));
  assert.ok(t.html.includes("https://cyclingzone.org/dashboard"));
  assertHasUnsubscribeLink(t);
  assertHasSharedFooter(t);
  assertNoEmDash(t, "winback");
});

test("winback email: rank/pool clause is omitted (not blank/undefined) when the manager has no active-season standing", () => {
  const t = buildWinbackEmail({ teamName: "Team Velodrome", daysSinceLastSeen: 60, rankInDivision: null, poolLabel: null, unsubscribeUrl: UNSUB_URL });
  assert.ok(!t.html.includes("undefined"));
  assert.ok(!t.html.includes("null"));
  assert.ok(t.html.includes("Team Velodrome is still yours, exactly as you left it. It kept racing while you were away."));
  assert.ok(!t.html.includes("currently sits"), "no dangling 'currently sits N in POOL' fragment when rank/pool are absent");
});

test("winback email: daysSinceLastSeen has no effect on the copy (locked draft reads the same for every manager)", () => {
  const withDays = buildWinbackEmail({ teamName: "Team Velodrome", daysSinceLastSeen: 200, rankInDivision: null, poolLabel: null, unsubscribeUrl: UNSUB_URL });
  const neverSeen = buildWinbackEmail({ teamName: "Team Velodrome", daysSinceLastSeen: null, rankInDivision: null, poolLabel: null, unsubscribeUrl: UNSUB_URL });
  assert.equal(withDays.html, neverSeen.html);
  assert.ok(!withDays.html.includes("200"));
});

test("winback email falls back to a generic team name when teamName is missing", () => {
  const t = buildWinbackEmail({ teamName: "", daysSinceLastSeen: 40, unsubscribeUrl: UNSUB_URL });
  assert.equal(t.subject, "We missed you. Season 4 starts 28 September.");
  assert.ok(t.html.includes("your team is still yours"));
});

test("winback email escapes the pool label (no HTML injection from league_divisions.label)", () => {
  const t = buildWinbackEmail({
    teamName: "T",
    daysSinceLastSeen: 30,
    rankInDivision: 1,
    poolLabel: "<b>Pool</b>",
    unsubscribeUrl: UNSUB_URL,
  });
  assert.ok(!t.html.includes("<b>Pool</b>"));
  assert.ok(t.html.includes("&lt;b&gt;Pool&lt;/b&gt;"));
});

test("winback email CTA carries utm_source=email&utm_medium=winback&utm_campaign=winback", () => {
  const t = buildWinbackEmail({ teamName: "T", daysSinceLastSeen: 40, unsubscribeUrl: UNSUB_URL });
  assert.match(t.html, /href="https:\/\/cyclingzone\.org\/dashboard\?utm_source=email&amp;utm_medium=winback&amp;utm_campaign=winback"/);
  assert.match(t.text, /Go to your team: https:\/\/cyclingzone\.org\/dashboard\?utm_source=email&utm_medium=winback&utm_campaign=winback$/m);
});

test("winback email: language 'da' renders the Danish copy, no em-dash, no English residue", () => {
  const t = buildWinbackEmail({
    teamName: "Team Velodrome",
    daysSinceLastSeen: 45,
    rankInDivision: 4,
    poolLabel: "D3 Pool A",
    unsubscribeUrl: UNSUB_URL,
    language: "da",
  });
  assert.equal(t.subject, "Vi har savnet dig. Sæson 4 starter 28. september.");
  assert.ok(t.html.includes("Hej,"));
  assert.ok(t.html.includes("Team Velodrome er stadig dit, præcis som du forlod det."));
  assert.ok(t.html.includes("og ligger lige nu som nr. 4 i D3 Pool A."));
  assert.ok(t.html.includes("<strong>En rigtig bestyrelse kommer med sæson 4.</strong>"));
  assert.ok(t.html.includes(">Gå til dit hold<"));
  assertNoEmDash(t, "winback da");
  assert.ok(!t.html.includes("Hi,"));
  assert.ok(!t.html.includes("Go to your team<"));
});

test("unsubscribe URL is quote-escaped so a value cannot break out of the href attribute", () => {
  // The unsubscribe URL is the one caller-provided value that lands inside an
  // href="..." attribute. A double quote in it must be entity-encoded, or the
  // value could close the attribute and inject markup (CodeQL js/incomplete-
  // html-attribute-sanitization).
  const t = buildWelcomeEmail({
    teamName: "T",
    unsubscribeUrl: 'https://cyclingzone.org/u?token="><script>alert(1)</script>',
  });
  assert.ok(!t.html.includes('"><script>'), "attribute-breaking sequence must not survive");
  assert.ok(t.html.includes("&quot;&gt;&lt;script&gt;"), "quote and angle brackets are entity-encoded");
});

// ─── #2853 · UTM on every CTA link (utm_source=email, medium/campaign=type) ─
// The Discord CTA deliberately carries no UTM — it leaves the funnel this
// tagging measures.

test("welcome email CTA carries utm_source=email&utm_medium=welcome&utm_campaign=welcome", () => {
  const t = buildWelcomeEmail({ teamName: "T", unsubscribeUrl: UNSUB_URL });
  assert.match(t.html, /href="https:\/\/cyclingzone\.org\/dashboard\?utm_source=email&amp;utm_medium=welcome&amp;utm_campaign=welcome"/);
  assert.match(t.text, /Open your dashboard: https:\/\/cyclingzone\.org\/dashboard\?utm_source=email&utm_medium=welcome&utm_campaign=welcome$/m);
});

test("race_digest email CTA carries utm_source=email&utm_medium=race_digest&utm_campaign=race_digest", () => {
  const t = buildRaceDigestEmail({ teamName: "T", results: [{ riderName: "R", rank: 1, raceName: "Race" }], unsubscribeUrl: UNSUB_URL });
  assert.match(t.html, /href="https:\/\/cyclingzone\.org\/resultater\?utm_source=email&amp;utm_medium=race_digest&amp;utm_campaign=race_digest"/);
  assert.match(t.text, /See all results: https:\/\/cyclingzone\.org\/resultater\?utm_source=email&utm_medium=race_digest&utm_campaign=race_digest$/m);
});

test("UTM query string is never present on the unsubscribe link or the Discord link, only on the primary CTA", () => {
  const t = buildWelcomeEmail({ teamName: "T", unsubscribeUrl: UNSUB_URL });
  assert.ok(!t.html.includes(`${UNSUB_URL}?utm`), "unsubscribe link must stay exactly what the caller passed in");
  assert.ok(!t.html.includes(`${DISCORD_URL}?utm`), "Discord link must stay untagged");
  assertHasUnsubscribeLink(t);
});

test("buildLoopEmail dispatches by type", () => {
  const welcome = buildLoopEmail("welcome", { teamName: "T", unsubscribeUrl: UNSUB_URL });
  assert.equal(welcome.subject, "Your team is on the start line");
  const day1 = buildLoopEmail("day1", { teamName: "T", hasResults: true, unsubscribeUrl: UNSUB_URL });
  assert.equal(day1.subject, "Day 1: your riders have already raced");
  const digest = buildLoopEmail("race_digest", { teamName: "T", results: [], unsubscribeUrl: UNSUB_URL });
  assert.equal(digest.subject, "T raced while you were away");
  const winback = buildLoopEmail("winback", { teamName: "T", unsubscribeUrl: UNSUB_URL });
  assert.equal(winback.subject, "We missed you. Season 4 starts 28 September.");
});

test("buildLoopEmail throws for an unknown type", () => {
  assert.throws(() => buildLoopEmail("nonexistent", {}));
});

// ─── #2853 DA follow-up (2026-09-03): users.language selects EN vs DA copy ──
// Faithful translation of the locked EN text in
// docs/drafts/mailtekster-2853-v2-dolmer-2026-09-02.md, added in this PR's
// "DA-oversaettelse" section. 'da' selects the Danish copy; any other value
// (including undefined/unset) falls back to English, matching the
// frontend's LanguageProvider default.

const EN_MARKERS = [
  "Hi,",
  "Open your dashboard",
  "See all results",
  "Join the Discord",
  "Something broken or confusing? Come say hi on Discord, I read everything.",
  "You are receiving this because you have a Cycling Zone account.",
  "Unsubscribe from these emails",
];

function assertNoEnglishResidue(template) {
  for (const marker of EN_MARKERS) {
    assert.ok(!template.html.includes(marker), `html must not contain English marker "${marker}"`);
    assert.ok(!template.text.includes(marker), `text must not contain English marker "${marker}"`);
  }
}

test("welcome email: language 'da' renders Danish subject, body, steps and shared footer, no em-dash, no English residue", () => {
  const t = buildWelcomeEmail({ teamName: "Team Velodrome", unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.equal(t.subject, "Dit hold er på startlinjen");
  assert.ok(t.html.includes("Velkommen til Cycling Zone"));
  assert.ok(t.html.includes("Team Velodrome"));
  assert.ok(t.html.includes("Byd på en rytter du kan lide"));
  assert.ok(t.html.includes("Skriv en ung rytter under kontrakt"));
  assert.ok(t.html.includes("Træning og opstilling"));
  assert.ok(t.text.includes("1. Byd på en rytter du kan lide"));
  assert.ok(t.html.includes("Åbn dit dashboard"));
  assert.ok(t.html.includes("Er noget i stykker eller uklart? Kom forbi Discord, jeg læser alt."));
  assert.ok(t.html.includes("Deltag i Discord"));
  assert.ok(t.html.includes("Dolmer, Cycling Zone"));
  assert.ok(t.html.includes("Afmeld disse mails"));
  assertHasUnsubscribeLink(t);
  assertNoEmDash(t, "welcome da");
  assertNoEnglishResidue(t);
});

test("welcome email: language 'da' falls back to 'dit hold' when teamName is missing", () => {
  const t = buildWelcomeEmail({ teamName: null, unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.ok(t.html.includes("dit hold"));
  assert.ok(!t.html.includes("null"));
});

test("welcome email: any language other than 'da' (including unset) renders the English copy", () => {
  const noLang = buildWelcomeEmail({ teamName: "T", unsubscribeUrl: UNSUB_URL });
  const unknownLang = buildWelcomeEmail({ teamName: "T", unsubscribeUrl: UNSUB_URL, language: "fr" });
  assert.equal(noLang.subject, "Your team is on the start line");
  assert.equal(unknownLang.subject, "Your team is on the start line");
});

test("day1 email: language 'da' renders the Danish copy for both hasResults variants, no em-dash, no English residue", () => {
  const withResults = buildDay1Email({ teamName: "Team Velodrome", hasResults: true, unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.equal(withResults.subject, "Dag 1: dine ryttere har allerede kørt");
  assert.ok(withResults.html.includes("kørte mens du var væk"));
  assertNoEmDash(withResults, "day1 da hasResults=true");
  assertNoEnglishResidue(withResults);

  const noResults = buildDay1Email({ teamName: "Team Velodrome", hasResults: false, unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.equal(noResults.subject, "Dag 1: dit første løb er på kalenderen");
  assert.ok(noResults.html.includes("første løb er på kalenderen"));
  assert.ok(!noResults.html.includes("kørte mens du var væk"), "must not claim results exist when they don't (DA)");
  assertNoEmDash(noResults, "day1 da hasResults=false");
  assertNoEnglishResidue(noResults);
});

test("race_digest email: language 'da' renders the Danish copy, uses 'placering' for rank, no em-dash, no English residue", () => {
  const t = buildRaceDigestEmail({
    teamName: "Team Velodrome",
    results: [{ riderName: "Jonas Vingegaard", rank: 3, raceName: "Vuelta a Andalucia" }],
    unsubscribeUrl: UNSUB_URL,
    language: "da",
  });
  assert.equal(t.subject, "Team Velodrome kørte mens du var væk");
  assert.ok(t.html.includes("Bedste resultater siden dit sidste besøg"));
  assert.ok(t.html.includes("placering 3 i Vuelta a Andalucia"));
  assert.ok(t.html.includes("Se alle resultater"));
  assertNoEmDash(t, "race_digest da");
  assertNoEnglishResidue(t);
});

test("race_digest email: language 'da' with no results uses the Danish generic line, not an invented one", () => {
  const t = buildRaceDigestEmail({ teamName: "Team Velodrome", results: [], unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.ok(t.html.includes("Dit holds resultater siden dit sidste besøg er klar."));
  assert.ok(!/placering \d/.test(t.html), "no invented rank when there are no results (DA)");
});

test("race_digest email: language 'da' falls back to 'Dit hold' when teamName is missing", () => {
  const t = buildRaceDigestEmail({ teamName: null, results: [{ riderName: "R", rank: 1, raceName: "Race" }], unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.equal(t.subject, "Dit hold kørte mens du var væk");
});

test("buildLoopEmail passes language through for all three types", () => {
  const welcome = buildLoopEmail("welcome", { teamName: "T", unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.equal(welcome.subject, "Dit hold er på startlinjen");
  const day1 = buildLoopEmail("day1", { teamName: "T", hasResults: true, unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.equal(day1.subject, "Dag 1: dine ryttere har allerede kørt");
  const digest = buildLoopEmail("race_digest", { teamName: "T", results: [], unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.equal(digest.subject, "T kørte mens du var væk");
  const winback = buildLoopEmail("winback", { teamName: "T", unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.equal(winback.subject, "Vi har savnet dig. Sæson 4 starter 28. september.");
});

// ─── shell: dark-mode lock, wordmark, radius (#2853 follow-up 2026-09-08) ────
//
// The owner opened a test mail in Outlook.com (hotmail) dark mode and got a
// slate-grey band, olive buttons and white button labels: the client had
// repainted every colour we set inline. These tests pin the three defences
// that answer that (meta tags, [data-ogsc]/[data-ogsb] + prefers-color-scheme
// overrides, bgcolor attributes) plus the wordmark image and the 5px radius,
// once for every template and both languages, so a future edit to wrapHtml
// cannot quietly drop one of them.

function allTemplates() {
  return [
    ["welcome en", buildWelcomeEmail({ teamName: "T", unsubscribeUrl: UNSUB_URL })],
    ["welcome da", buildWelcomeEmail({ teamName: "T", unsubscribeUrl: UNSUB_URL, language: "da" })],
    ["day1 hasResults", buildDay1Email({ teamName: "T", hasResults: true, unsubscribeUrl: UNSUB_URL })],
    ["day1 noResults", buildDay1Email({ teamName: "T", hasResults: false, unsubscribeUrl: UNSUB_URL })],
    ["day1 pause", buildDay1Email({ teamName: "T", hasResults: false, seasonPause: true, nextSeasonStart: "2027-01-04", unsubscribeUrl: UNSUB_URL })],
    ["day1 pause da, no date", buildDay1Email({ teamName: "T", hasResults: false, seasonPause: true, unsubscribeUrl: UNSUB_URL, language: "da" })],
    [
      "race_digest",
      buildRaceDigestEmail({
        teamName: "T",
        results: [{ riderName: "R", rank: 1, raceName: "Race" }],
        unsubscribeUrl: UNSUB_URL,
      }),
    ],
    [
      "winback",
      buildWinbackEmail({
        teamName: "T",
        daysSinceLastSeen: 45,
        rankInDivision: 4,
        poolLabel: "D3 Pool A",
        unsubscribeUrl: UNSUB_URL,
      }),
    ],
  ];
}

test("every template declares a light-only colour scheme in the head", () => {
  for (const [label, t] of allTemplates()) {
    assert.ok(t.html.includes('<meta name="color-scheme" content="light">'), `${label}: color-scheme meta`);
    assert.ok(
      t.html.includes('<meta name="supported-color-schemes" content="light">'),
      `${label}: supported-color-schemes meta`,
    );
    assert.ok(t.html.includes("color-scheme:light;supported-color-schemes:light;"), `${label}: root color-scheme`);
  }
});

test("every template ships the Outlook.com dark-mode overrides for band, buttons and body", () => {
  for (const [label, t] of allTemplates()) {
    assert.ok(
      t.html.includes(`[data-ogsc] .cz-band,[data-ogsb] .cz-band{background-color:${NAVY} !important;}`),
      `${label}: band stays navy in Outlook dark mode`,
    );
    assert.ok(
      t.html.includes(
        `[data-ogsc] .cz-btn,[data-ogsb] .cz-btn{background-color:${GOLD} !important;color:${NAVY} !important;}`,
      ),
      `${label}: primary button stays gold with a navy label`,
    );
    assert.ok(
      t.html.includes(`[data-ogsc] .cz-btn-label,[data-ogsb] .cz-btn-label{color:${NAVY} !important;}`),
      `${label}: inner label span locked`,
    );
    assert.ok(
      t.html.includes(`[data-ogsc] .cz-card,[data-ogsb] .cz-card{background-color:#ffffff !important;}`),
      `${label}: card stays white`,
    );
    // Every selector in a group must carry its own prefix; a bare ".cz-body p"
    // in the Outlook block would leak the override into light mode too.
    assert.ok(
      t.html.includes(
        `[data-ogsc] .cz-text,[data-ogsb] .cz-text,[data-ogsc] .cz-body p,[data-ogsb] .cz-body p,` +
          `[data-ogsc] .cz-body li,[data-ogsb] .cz-body li{color:#1a1a1a !important;}`,
      ),
      `${label}: multi-selector groups are prefixed per selector`,
    );
  }
});

test("every template ships a prefers-color-scheme dark block with the same colours", () => {
  for (const [label, t] of allTemplates()) {
    const media = t.html.match(/@media \(prefers-color-scheme:dark\)\{[\s\S]*?\}\}/);
    assert.ok(media, `${label}: has a prefers-color-scheme dark block`);
    const css = media[0];
    assert.ok(css.includes(`.cz-band{background-color:${NAVY} !important;}`), `${label}: band navy`);
    assert.ok(css.includes(`.cz-btn{background-color:${GOLD} !important;color:${NAVY} !important;}`), `${label}: button gold`);
    assert.ok(css.includes(`.cz-btn-label{color:${NAVY} !important;}`), `${label}: button label navy`);
    assert.ok(css.includes(`.cz-card{background-color:#ffffff !important;}`), `${label}: body stays white`);
  }
});

test("every coloured cell carries a bgcolor attribute next to the inline background", () => {
  for (const [label, t] of allTemplates()) {
    assert.ok(t.html.includes(`bgcolor="${NAVY}"`), `${label}: navy band has bgcolor`);
    assert.ok(t.html.includes('bgcolor="#ffffff"'), `${label}: white card has bgcolor`);
    assert.ok(t.html.includes('bgcolor="#f4f4f4"'), `${label}: page background has bgcolor`);
  }
});

test("the wordmark is an image with alt text and a styled fallback for blocked images", () => {
  for (const [label, t] of allTemplates()) {
    assert.ok(t.html.includes(`src="${WORDMARK_URL}"`), `${label}: hosted wordmark PNG`);
    assert.ok(t.html.includes('alt="Cycling Zone"'), `${label}: alt text`);
    assert.match(
      t.html,
      /<img src="[^"]+wordmark-email\.[0-9a-f]{8}\.png" alt="Cycling Zone" width="\d+" height="\d+"/,
      `${label}: sized img on a content-hashed URL`,
    );
    // When the image is blocked the alt text inherits the img's own font
    // styles, so it still reads as an uppercase white logotype on the band.
    const img = t.html.match(/<img [^>]*wordmark-email\.[0-9a-f]{8}\.png[^>]*>/)[0];
    assert.ok(img.includes("text-transform:uppercase"), `${label}: fallback text uppercased`);
    assert.ok(img.includes("color:#ffffff"), `${label}: fallback text readable on navy`);
    assert.ok(img.includes("font-weight:700"), `${label}: fallback text bold`);
  }
});

test("both buttons use the 5px house radius and keep a navy label on gold", () => {
  for (const [label, t] of allTemplates()) {
    const primary = t.html.match(/<a class="cz-btn"[^>]*>/)[0];
    assert.ok(primary.includes("border-radius:5px"), `${label}: primary button radius`);
    assert.ok(primary.includes(`background-color:${GOLD}`), `${label}: primary button gold`);
    assert.ok(primary.includes(`color:${NAVY}`), `${label}: primary button label navy`);
    assert.match(
      t.html,
      new RegExp(`<a class="cz-btn"[^>]*><span class="cz-btn-label" style="color:${NAVY};`),
      `${label}: primary label colour restated on an inner span`,
    );

    const outline = t.html.match(/<a class="cz-btn-outline"[^>]*>/)[0];
    assert.ok(outline.includes("border-radius:5px"), `${label}: Discord button radius`);
    assert.ok(outline.includes(`border:1px solid ${NAVY}`), `${label}: Discord button navy outline`);
    assert.match(
      t.html,
      new RegExp(`<a class="cz-btn-outline"[^>]*><span class="cz-btn-outline-label" style="color:${NAVY};`),
      `${label}: Discord label colour restated on an inner span`,
    );
  }
});

test("the shell changes did not touch the locked copy or the plain-text part", () => {
  const en = buildWelcomeEmail({ teamName: "Team Velodrome", unsubscribeUrl: UNSUB_URL });
  assert.ok(en.text.startsWith("Hi,"), "plain text still opens on the locked greeting");
  assert.ok(!en.text.includes("cz-"), "no markup leaked into the plain-text part");
  assert.ok(!en.text.includes("wordmark"), "no image reference in the plain-text part");
  assert.ok(en.html.includes("Welcome to Cycling Zone, and thanks for creating Team Velodrome."), "intro unchanged");
  const da = buildWelcomeEmail({ teamName: "Holdet", unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.ok(da.html.includes("Velkommen til Cycling Zone, og tak fordi du oprettede Holdet."), "DA intro unchanged");
  assert.equal(da.html.includes('<html lang="da"'), true, "html lang follows the recipient language");
});

test("winback email renders the EN rank as an ordinal (1st, 2nd, 3rd, 11th, 22nd)", () => {
  const cases = { 1: "1st", 2: "2nd", 3: "3rd", 4: "4th", 11: "11th", 12: "12th", 13: "13th", 21: "21st", 22: "22nd" };
  for (const [rank, word] of Object.entries(cases)) {
    const t = buildWinbackEmail({ teamName: "T", daysSinceLastSeen: 30, rankInDivision: Number(rank), poolLabel: "D3 Pool A", unsubscribeUrl: UNSUB_URL });
    assert.ok(t.text.includes(`and currently sits ${word} in D3 Pool A.`), `rank ${rank}`);
  }
});

// ─── season_signup_reminder (#5814) ─────────────────────────────────────────
// Copy in docs/drafts/2026-09-27-season-signup-reminder-mail.md.

const REMINDER_BULLETS_EN = [
  "Training has been rebuilt for season 4.",
  "A real board arrives with season 4.",
  "Your U23 and junior squads are open.",
  "Rider values have been recalculated.",
  "Same chances to develop, whatever your division.",
  "A new race engine is on its way.",
];
const REMINDER_BULLETS_DA = [
  "Træningen er bygget om til sæson 4.",
  "En rigtig bestyrelse kommer med sæson 4.",
  "Dine U23- og juniorhold er åbne.",
  "Rytterværdierne er regnet om.",
  "Samme muligheder for udvikling, uanset division.",
  "En ny løbsmotor er på vej.",
];

test("season signup reminder EN: subject, winback opening line, intro, all six bullets in order, closing, CTA, footer, no em-dash", () => {
  const t = buildSeasonSignupReminderEmail({
    teamName: "Team Velodrome",
    rankInDivision: 5,
    poolLabel: "Division 3 B",
    unsubscribeUrl: UNSUB_URL,
    language: "en",
  });
  assert.equal(t.subject, "Season 4 starts Monday. One tap keeps your spot.");
  assert.ok(t.html.includes("Hi,"));
  assert.ok(t.text.includes("Team Velodrome is still yours, exactly as you left it. It kept racing while you were away and currently sits 5th in Division 3 B."));
  assert.ok(t.text.includes("A lot has happened since you were last here, and more lands with season 4:"));
  let last = -1;
  for (const lead of REMINDER_BULLETS_EN) {
    const at = t.html.indexOf(`<strong>${lead}</strong>`);
    assert.ok(at > last, `bullet "${lead}" present and in order`);
    last = at;
  }
  assert.ok(t.text.includes("Races are run in segments, so breaks, climbs and finales play out where they should. I switch it on when it is ready."));
  assert.ok(t.text.includes("Value now follows the rating you see on the card, so training you can see becomes value you can see."));
  assert.ok(t.text.includes("on Graduation Day you decide who moves up, who is sold and who is released."));
  assert.ok(t.text.includes("press Sign up for next season on your dashboard before 19:00 Danish time on Sunday 27 September."));
  assert.ok(t.text.includes("If you miss it, nothing is deleted, and one tap brings you back later."));
  assert.ok(t.html.includes(">Keep my spot<"));
  assert.match(t.html, /href="https:\/\/cyclingzone\.org\/dashboard\?utm_source=email&amp;utm_medium=signup_reminder&amp;utm_campaign=signup_reminder"/);
  assert.match(t.text, /Keep my spot: https:\/\/cyclingzone\.org\/dashboard\?utm_source=email&utm_medium=signup_reminder&utm_campaign=signup_reminder$/m);
  assert.equal((t.html.match(/class="cz-btn"/g) || []).length, 1, "exactly one gold primary button");
  assertHasUnsubscribeLink(t);
  assertHasSharedFooter(t);
  assertNoEmDash(t, "season signup reminder en");
  // The outdated win-back lines must not leak into this mail.
  assert.ok(!t.text.includes("this is the week"));
  assert.ok(!t.text.includes("U23 and junior squads are next"));
  assert.ok(!t.text.includes("A new race engine arrives with season 4"));
});

test("season signup reminder DA: Danish copy, all six bullets in order, CTA, no em-dash, no English residue", () => {
  const t = buildSeasonSignupReminderEmail({
    teamName: "Team Velodrome",
    rankInDivision: 5,
    poolLabel: "Division 3 B",
    unsubscribeUrl: UNSUB_URL,
    language: "da",
  });
  assert.equal(t.subject, "Sæson 4 starter mandag. Ét tryk holder din plads.");
  assert.ok(t.html.includes("Hej,"));
  assert.ok(t.text.includes("Team Velodrome er stadig dit, præcis som du forlod det. Holdet kørte videre mens du var væk og ligger lige nu som nr. 5 i Division 3 B."));
  assert.ok(t.text.includes("Der er sket meget siden sidst, og mere lander med sæson 4:"));
  let last = -1;
  for (const lead of REMINDER_BULLETS_DA) {
    const at = t.html.indexOf(`<strong>${lead}</strong>`);
    assert.ok(at > last, `bullet "${lead}" present and in order`);
    last = at;
  }
  assert.ok(t.text.includes("Jeg tænder den, når den er klar."));
  assert.ok(t.text.includes("tryk Tilmeld dig næste sæson på dit dashboard før kl. 19 søndag 27. september."));
  assert.ok(t.text.includes("Når du det ikke, slettes intet, og ét tryk henter dig tilbage senere."));
  assert.ok(t.html.includes(">Behold min plads<"));
  assert.ok(t.text.includes("Behold min plads: https://cyclingzone.org/dashboard?utm_source=email&utm_medium=signup_reminder&utm_campaign=signup_reminder"));
  assertNoEmDash(t, "season signup reminder da");
  assert.ok(!t.html.includes("Hi,"));
  assert.ok(!t.html.includes("Keep my spot<"));
});

test("season signup reminder: rank/pool clause dropped without a standing, team name escaped, generic fallback name", () => {
  const noRank = buildSeasonSignupReminderEmail({ teamName: "Team <b>X</b>", rankInDivision: null, poolLabel: null, unsubscribeUrl: UNSUB_URL });
  assert.ok(noRank.text.includes("Team <b>X</b> is still yours, exactly as you left it. It kept racing while you were away."));
  assert.ok(noRank.html.includes("Team &lt;b&gt;X&lt;/b&gt; is still yours"));
  assert.ok(!noRank.html.includes("<b>X</b>"));
  assert.ok(!noRank.text.includes("undefined") && !noRank.text.includes("null"));
  const noName = buildSeasonSignupReminderEmail({ teamName: "", rankInDivision: null, poolLabel: null, unsubscribeUrl: UNSUB_URL });
  assert.ok(noName.text.includes("your team is still yours"));
});

test("season signup reminder shares the win-back opening line verbatim (same helper, EN and DA)", () => {
  for (const language of ["en", "da"]) {
    const args = { teamName: "Team Velodrome", rankInDivision: 5, poolLabel: "Division 3 B", unsubscribeUrl: UNSUB_URL, language };
    const winbackOpening = buildWinbackEmail({ ...args, daysSinceLastSeen: 40 }).text.split("\n\n")[1];
    const reminderOpening = buildSeasonSignupReminderEmail(args).text.split("\n\n")[1];
    assert.equal(reminderOpening, winbackOpening, language);
  }
});

// ─── s5-launch campaign (#6554) ─────────────────────────────────────────────

test("s5-launch email (EN): subject, Season 5 copy, CTA with s5-launch UTM, Dolmer signature, unsubscribe", () => {
  const t = buildS5LaunchEmail({ unsubscribeUrl: UNSUB_URL, language: "en" });
  assert.equal(t.subject, "A new season in Cycling Zone");
  assert.ok(t.html.includes("SEASON 5"));
  assert.ok(t.html.includes("The season change is on 25 October"));
  assert.ok(t.html.includes("You can play without a subscription."));
  assert.ok(t.html.includes("utm_campaign=s5-launch"));
  assert.ok(t.text.includes("Open Cycling Zone: "));
  assert.ok(t.text.includes("Dolmer, Cycling Zone"));
  assertHasUnsubscribeLink(t);
  assertHasSharedFooter(t);
  assertNoEmDash(t, "s5-launch");
});

test("s5-launch email (DA): Danish subject and copy with æøå", () => {
  const t = buildS5LaunchEmail({ unsubscribeUrl: UNSUB_URL, language: "da" });
  assert.equal(t.subject, "En ny sæson i Cycling Zone");
  assert.ok(t.html.includes("SÆSON 5"));
  assert.ok(t.text.includes("Sæsonskiftet er 25. oktober"));
  assert.ok(t.text.includes("Åbn Cycling Zone: "));
  assertNoEmDash(t, "s5-launch da");
});

test("s5-launch email falls back to English for an unknown language", () => {
  const t = buildS5LaunchEmail({ unsubscribeUrl: UNSUB_URL, language: "fr" });
  assert.equal(t.subject, "A new season in Cycling Zone");
});

// ─── s5-launch fixes (#6300) ────────────────────────────────────────────────

const S5_URL = "https://cyclingzone.org/dashboard?utm_source=email&utm_medium=email&utm_campaign=s5-launch";

test("s5-launch CTA is the GROWTH_STACK §3 link (medium=email), in html and text, EN and DA", () => {
  for (const language of ["en", "da"]) {
    const t = buildS5LaunchEmail({ unsubscribeUrl: UNSUB_URL, language });
    assert.ok(t.html.includes(`href="${S5_URL.replace(/&/g, "&amp;")}"`), `${language}: html CTA href`);
    assert.ok(t.text.includes(`: ${S5_URL}`), `${language}: text CTA`);
    assert.ok(!t.html.includes("utm_medium=s5-launch") && !t.text.includes("utm_medium=s5-launch"), `${language}: no loop-type medium`);
  }
});

test("s5-launch footer states the season-update consent, not the shared account line (EN)", () => {
  const t = buildS5LaunchEmail({ unsubscribeUrl: UNSUB_URL, language: "en" });
  const line = "You’re receiving this because you opted in to emails about season updates.";
  assert.ok(t.html.includes(line), "html footer line");
  assert.ok(t.html.includes(`>Unsubscribe</a>`), "html link text");
  assert.ok(t.text.includes(`${line} Unsubscribe: ${UNSUB_URL}`), "text footer");
  assert.ok(!t.html.includes("you have a Cycling Zone account") && !t.text.includes("you have a Cycling Zone account"));
});

test("s5-launch footer states the season-update consent, not the shared account line (DA)", () => {
  const t = buildS5LaunchEmail({ unsubscribeUrl: UNSUB_URL, language: "da" });
  const line = "Du får denne mail, fordi du har sagt ja til e-mails om sæsonopdateringer.";
  assert.ok(t.html.includes(line), "html footer line");
  assert.ok(t.html.includes(`>Afmeld e-mails</a>`), "html link text");
  assert.ok(t.text.includes(`${line} Afmeld e-mails: ${UNSUB_URL}`), "text footer");
  assert.ok(!t.html.includes("Cycling Zone-konto") && !t.text.includes("Cycling Zone-konto"));
});

test("s5-launch withPreheader: false sends without the preheader (the off switch still works)", () => {
  for (const language of ["en", "da"]) {
    const t = buildS5LaunchEmail({ unsubscribeUrl: UNSUB_URL, language, withPreheader: false });
    assert.ok(!t.html.includes("cz-preheader"), `${language}: no preheader when switched off`);
  }
});

test("s5-launch default send has the owner-approved hidden preheader right after <body>, EN and DA, html part only (#6300, go 22/10)", () => {
  const cases = {
    en: "Take another look ahead of the 25 October season change.",
    da: "Kig ind igen før sæsonskiftet 25. oktober.",
  };
  for (const [language, preheader] of Object.entries(cases)) {
    const t = buildS5LaunchEmail({ unsubscribeUrl: UNSUB_URL, language });
    const match = t.html.match(/<body[^>]*>\s*<div class="cz-preheader" style="([^"]*)">([^<]*)<\/div>/);
    assert.ok(match, `${language}: preheader div is the first element in <body>`);
    assert.equal(match[2], preheader, `${language}: preheader text`);
    assert.ok(match[1].includes("display:none"), `${language}: display:none`);
    assert.ok(match[1].includes("mso-hide:all"), `${language}: mso-hide:all`);
    assert.ok(!t.text.includes(preheader), `${language}: not repeated in the plain-text part`);
  }
});

test("no other mail type gets a preheader or the s5 footer", () => {
  for (const language of ["en", "da"]) {
    const others = [
      buildWelcomeEmail({ teamName: "Team Velodrome", unsubscribeUrl: UNSUB_URL, language }),
      buildDay1Email({ teamName: "Team Velodrome", hasResults: true, unsubscribeUrl: UNSUB_URL, language }),
      buildRaceDigestEmail({ teamName: "Team Velodrome", results: [], unsubscribeUrl: UNSUB_URL, language }),
      buildWinbackEmail({ teamName: "Team Velodrome", rankInDivision: 2, poolLabel: "Division 2", unsubscribeUrl: UNSUB_URL, language }),
      buildSeasonSignupReminderEmail({ teamName: "Team Velodrome", rankInDivision: 2, poolLabel: "Division 2", unsubscribeUrl: UNSUB_URL, language }),
    ];
    for (const t of others) {
      assert.ok(!t.html.includes("cz-preheader"), `${language} ${t.subject}: no preheader`);
      assert.ok(!t.html.includes("season updates") && !t.html.includes("sæsonopdateringer"), `${language} ${t.subject}: shared footer`);
    }
  }
});

// Byte-for-byte guard (#6300): sha256 of JSON.stringify({subject, html, text})
// for every other mail type, EN and DA, taken from main BEFORE the s5-launch
// overrides were added to wrapHtml/wrapText. If one of these fails after an
// intentional copy/layout change to that mail, re-take its hash; if it fails
// after a change to the s5-launch mail only, the shared shell leaked.
test("every other mail type is byte-identical to before the s5-launch overrides", () => {
  const U = "https://cyclingzone.org/api/email/unsubscribe?token=abc.def";
  const baseline = {
    "welcome:en": "f64bc5d21f08d8252ea434a706c3046c68452442afb1cd7451f466d57e6646ee",
    "day1:en": "b7f2b2da178ac5ac082b78f27017b7d3d8d6356f90d4254512fbadf3438cb445",
    "race_digest:en": "e2a1df99961c4d3424d9eddf956b40a2b0c1ab938c07b6069849d26a79af7bbb",
    "winback:en": "7ea19b1f64820add6b691e8bf15aa64754639b86b6221f8324617e58840f498e",
    "signup_reminder:en": "9f5177ed77a82bd9e3fafba9f2c352a52504ab57ff03142cf5d21a819d4f5955",
    "welcome:da": "3c1f833633fcf6c32e37f6488783a603d88e01b36f53dc1f937c420e7d6a163f",
    "day1:da": "5fb52ee7da71682096ee99e2af689b3e553fe3843efb54e0cd5ac6ee849c4e79",
    "race_digest:da": "7a976ed5a9d475da8aa0552c549c364e6dcdbdb55c268f8715fb686395bffa8a",
    "winback:da": "076f08fbfa66c874fcb40ea668be360f39d1c4554fcb382c4b147cd34ff8de15",
    "signup_reminder:da": "22e5afd78911492bec498fbbf6bc2fe3597471fd0ad9d061ae14ab815b1e9360",
  };
  for (const language of ["en", "da"]) {
    const rendered = {
      welcome: buildWelcomeEmail({ teamName: "Team Velodrome", unsubscribeUrl: U, language }),
      day1: buildDay1Email({ teamName: "Team Velodrome", hasResults: true, unsubscribeUrl: U, language }),
      race_digest: buildRaceDigestEmail({
        teamName: "Team Velodrome",
        results: [{ riderName: "A", raceName: "R", rank: 3 }],
        unsubscribeUrl: U,
        language,
      }),
      winback: buildWinbackEmail({ teamName: "Team Velodrome", rankInDivision: 2, poolLabel: "Division 2", unsubscribeUrl: U, language }),
      signup_reminder: buildSeasonSignupReminderEmail({
        teamName: "Team Velodrome",
        rankInDivision: 2,
        poolLabel: "Division 2",
        unsubscribeUrl: U,
        language,
      }),
    };
    for (const [type, t] of Object.entries(rendered)) {
      const hash = createHash("sha256").update(JSON.stringify(t)).digest("hex");
      assert.equal(hash, baseline[`${type}:${language}`], `${type}:${language} changed`);
    }
  }
});

// ─── S6 campaign drafts (#8584, #8396) ──────────────────────────────────────
// The drafts stay outside the mail loop and the senders; these tests cover
// every edition x audience x language x subject variant.
const S6_UNSUB = "https://cyclingzone.org/api/email/unsubscribe?token=preview%2Btoken";
const S6_HERO_FILES = new URL("../../frontend/public/email/s6/", import.meta.url);

function s6Hrefs(html) {
  return [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => new URL(href.replaceAll("&amp;", "&")));
}

for (const edition of ["before-start", "started"]) {
  for (const audience of ["active", "dormant", "away"]) {
    for (const language of ["en", "da"]) {
      for (const subjectVariant of ["a", "b"]) {
        test(`S6 draft renders ${edition} / ${audience} / ${language} / subject ${subjectVariant}`, async () => {
          const { buildS6SeasonEmail } = await import("./emailTemplates.js");
          const mail = buildS6SeasonEmail({
            edition,
            audience,
            language,
            subjectVariant,
            unsubscribeUrl: S6_UNSUB,
            teamName: "Hold A",
            divisionName: "Division 2",
          });
          const isStart = edition === "started";
          const all = mail.subject + mail.preheader + mail.html + mail.text;

          // Subject: the chosen arm of two, both short enough for a phone inbox.
          assert.equal(mail.subject, mail.subjectVariants[subjectVariant]);
          assert.notEqual(mail.subjectVariants.a, mail.subjectVariants.b);
          for (const subject of Object.values(mail.subjectVariants)) assert.ok(subject.length <= 50, subject);
          assert.ok(mail.preheader.length > 20 && mail.preheader.length <= 110);
          assert.match(mail.html, /class="cz-preheader"/);

          // Accessibility: lang + dir on <html> and on the body's first table, a title, one h1.
          assert.match(mail.html, new RegExp(`<html lang="${language}" dir="ltr"`));
          assert.match(mail.html, new RegExp(`<table role="presentation" lang="${language}" dir="ltr"`));
          assert.ok(mail.html.includes(`<title>${mail.subject.replaceAll("'", "&#39;")}</title>`));
          assert.equal((mail.html.match(/<h1\b/g) ?? []).length, 1);
          for (const tag of mail.html.match(/<table\b[^>]*>/g)) assert.match(tag, /role="presentation"/);

          // Hero: hosted PNG with an absolute URL, real alt text, and the file exists.
          // #8396 ejer 30/11: "started" leads with the training page and shows the route profile in a card.
          const images = [...mail.html.matchAll(/<img class="cz-hero" src="([^"]+)" alt="([^"]+)"/g)];
          const expected = isStart ? ["s6-traening-v1.png", "s6-ruteprofil-v1.png"] : [`s6-hero-${language}-v3.png`];
          assert.deepEqual(images.map(([, src]) => src), expected.map((f) => `https://cyclingzone.org/email/s6/${f}`));
          for (const [, , alt] of images) assert.ok(alt.length > 60, alt);
          for (const file of expected) assert.ok(existsSync(new URL(file, S6_HERO_FILES)), file);
          for (const img of mail.html.match(/<img\b[^>]*>/g)) assert.match(img, /\salt="[^"]+"/);

          // Personal fields: team name in the greeting and the team line with the division.
          assert.match(mail.html, /(Hi|Hej) Hold A,/);
          if (edition === "before-start") {
            // #8396 ejer 26/11: the S6 division is unknown before the switch, so mail 1 names none.
            assert.ok(!mail.html.includes("Division 2"), "before-start names no division");
            assert.ok(!mail.text.includes("Division 2"), "before-start text names no division");
            assert.match(mail.html, /<h2[^>]*>(What you can do now|Det kan du nu)<\/h2>/);
            assert.match(mail.text, /(Lofterne er væk|No more caps)/);
            assert.match(mail.text, /(Planlægning|Planning)\./);
          } else {
            // #8396 ejer 30/11: no team line; no caps is said early, before the image.
            assert.ok(!mail.text.includes("Division 2"), "started names no division");
            assert.match(mail.text.split("\n\n")[2], /(no longer have a cap|ikke længere et loft)/);
            assert.match(mail.html, /<h2[^>]*>(What you can do now|Det kan du nu)<\/h2>/);
          }

          // One primary button, 16px label, tall enough to tap (44px or more).
          const buttons = mail.html.match(/<a class="cz-btn"[^>]*>/g) ?? [];
          assert.equal(buttons.length, 1);
          assert.match(buttons[0], /padding:14px 28px/);
          assert.match(buttons[0], /font-size:16px;line-height:20px/);
          assert.match(mail.html, /class="cz-body"[^>]*font-size:16px;/);

          // List: six news items before the start (#8396 ejer 27/11: training and development first), three steps once it is underway.
          // #8396 ejer 30/11: two news items once the season is underway.
          assert.equal((mail.html.match(/<li\b/g) ?? []).length, isStart ? 2 : 6);
          assert.match(mail.html, /<ul\b/);

          // Links: the deep-linked CTA, the roadmap vote and the unsubscribe, all with UTM.
          // "started" adds planning, patch notes and Discord (Discord carries no UTM).
          const allHrefs = s6Hrefs(mail.html);
          assert.equal(allHrefs.filter((url) => url.hostname === "discord.gg").length, isStart ? 1 : 0);
          const hrefs = allHrefs.filter((url) => url.hostname !== "discord.gg");
          assert.equal(hrefs.length, isStart ? 5 : 3);
          for (const url of hrefs) {
            assert.equal(url.searchParams.get("utm_source"), "email");
            assert.equal(url.searchParams.get("utm_medium"), "email");
            assert.equal(url.searchParams.get("utm_campaign"), isStart ? "s6-started" : "s6-before-start");
            assert.equal(url.searchParams.get("utm_content"), `${audience}-${subjectVariant}`);
            assert.ok(mail.text.includes(url.href), url.href);
          }
          const [cta] = hrefs;
          const roadmap = hrefs.at(-2);
          const unsub = hrefs.at(-1);
          if (isStart) {
            // #8396 ejer 30/11: the button opens the training page; planning and patch notes are text links.
            assert.equal(cta.pathname, "/training");
            assert.deepEqual(hrefs.slice(1, 3).map((url) => url.pathname), ["/planning/workbench", "/patch-notes"]);
          } else {
            // #8396 ejer 26/11: "Gør holdet klar til sæson 6" åbner forsiden.
            assert.equal(cta.pathname, "/dashboard");
          }
          assert.equal(roadmap.pathname, "/roadmap");
          assert.equal(roadmap.searchParams.get("tab"), "vote");
          assert.equal(unsub.pathname, "/api/email/unsubscribe");
          assert.equal(unsub.searchParams.get("token"), "preview+token");

          // Footer: signature, consent reason, unsubscribe and sender details; no Discord.
          assert.match(mail.html, /Dolmer, Cycling Zone/);
          assert.match(mail.html, /Dolmer Digital, CVR 46524861/);
          assert.match(mail.text, /Dolmer Digital, CVR 46524861/);
          assert.match(mail.html, /class="cz-muted"[^>]*font-size:14px;/);
          if (!isStart) assert.doesNotMatch(all, /discord/i);

          // Away readers get the note about their old account; the others do not.
          assert.equal(/log in the same way|logger ind som før/.test(mail.text), audience === "away");

          // Tone: no em dash, no "we", no emoji.
          assert.doesNotMatch(all, /—/u);
          assert.doesNotMatch(all, /\p{Extended_Pictographic}/u);
          if (language === "en") assert.doesNotMatch(mail.text, /\b(we|our|us)\b/i);
          else assert.doesNotMatch(mail.text, /\b(vi|vores)\b/i);
        });
      }
    }
  }
}

test("S6 drafts give every audience its own opening per edition and language", async () => {
  const { buildS6SeasonEmail, S6_AUDIENCES, S6_EDITIONS } = await import("./emailTemplates.js");
  for (const edition of S6_EDITIONS) {
    for (const language of ["en", "da"]) {
      const texts = S6_AUDIENCES.map(
        (audience) => buildS6SeasonEmail({ edition, audience, language, unsubscribeUrl: S6_UNSUB }).text.split("\n\n")[2]
      );
      assert.equal(new Set(texts).size, S6_AUDIENCES.length, `${edition}/${language}`);
    }
  }
});

test("S6 drafts fall back to neutral wording without a team or division", async () => {
  const { buildS6SeasonEmail } = await import("./emailTemplates.js");
  const cases = [
    // #8396 ejer 30/11: no team line in either edition; only the greeting is personal.
    [{ language: "en" }, /Hi,/],
    [{ language: "da" }, /Hej,/],
    [{ language: "en", teamName: "Hold B" }, /Hi Hold B,/],
    [{ language: "da", teamName: "  ", divisionName: "Division 3" }, /Hej,/],
  ];
  for (const [input, greeting] of cases) {
    const mail = buildS6SeasonEmail({ edition: "started", audience: "active", unsubscribeUrl: S6_UNSUB, ...input });
    assert.match(mail.html, greeting);
    assert.ok(!mail.html.includes("Division 3"));
    assert.doesNotMatch(mail.html + mail.text, /undefined|null/);
  }
});

test("S6 drafts escape the team name", async () => {
  const { buildS6SeasonEmail } = await import("./emailTemplates.js");
  const mail = buildS6SeasonEmail({
    edition: "started",
    audience: "dormant",
    language: "en",
    unsubscribeUrl: S6_UNSUB,
    teamName: `<b>"Hold"</b>`,
  });
  assert.doesNotMatch(mail.html, /<b>"Hold"<\/b>/);
  assert.match(mail.html, /&lt;b&gt;&quot;Hold&quot;&lt;\/b&gt;/);
});

test("S6 drafts reject unknown editions, audiences and subject variants", async () => {
  const { buildS6SeasonEmail } = await import("./emailTemplates.js");
  const ok = { edition: "started", audience: "active", language: "en", unsubscribeUrl: S6_UNSUB };
  assert.throws(() => buildS6SeasonEmail({ ...ok, edition: "later" }), RangeError);
  assert.throws(() => buildS6SeasonEmail({ ...ok, audience: "current" }), RangeError);
  assert.throws(() => buildS6SeasonEmail({ ...ok, subjectVariant: "c" }), RangeError);
});

test("S6 audience follows days since the last visit: two and eight weeks", async () => {
  const { s6AudienceForDaysAway } = await import("./emailTemplates.js");
  assert.equal(s6AudienceForDaysAway(0), "active");
  assert.equal(s6AudienceForDaysAway(13), "active");
  assert.equal(s6AudienceForDaysAway(14), "dormant");
  assert.equal(s6AudienceForDaysAway(56), "dormant");
  assert.equal(s6AudienceForDaysAway(57), "away");
  assert.equal(s6AudienceForDaysAway(null), "away");
  assert.equal(s6AudienceForDaysAway(-1), "away");
});

test("S6 dark mode: the colour lock covers the new heading and the hero cell", async () => {
  const { buildS6SeasonEmail } = await import("./emailTemplates.js");
  const mail = buildS6SeasonEmail({ edition: "before-start", audience: "away", language: "da", unsubscribeUrl: S6_UNSUB });
  assert.match(mail.html, /<meta name="color-scheme" content="light">/);
  assert.match(mail.html, /@media \(prefers-color-scheme:dark\)\{\.cz-body h1\{/);
  assert.match(mail.html, /\[data-ogsc\] \.cz-body h1\{/);
  assert.match(mail.html, /<h1 class="cz-text"/);
  assert.match(mail.html, /<td class="cz-band" bgcolor="#1B2A4A"[^>]*>\s*<img class="cz-hero"/);
});
