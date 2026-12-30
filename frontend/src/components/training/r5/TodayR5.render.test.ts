// #7947 (ejer 23/11) · I dag R5 tegnet: een linje pr. rytter. Navnecellen er kun flag + navn,
// status staar fuldt skrevet i sin egen kolonne, traening og indsats har hver sin kolonne
// (Hvile · Let · Mellem · Haard), "Din dag ..."" er en hover/fokus-linje, menuen staar yderst,
// og assistentens dom er tilbage i raekken. Telefonen faar et kort med etiketter.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { transformSync } from "rolldown/utils";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createInstance } from "i18next";
import ICU from "i18next-icu";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";

const ENV = '({ DEV: false, VITE_SUPABASE_URL: "http://localhost:54321", VITE_SUPABASE_ANON_KEY: "test" })';
const loader = registerHooks({ resolve(specifier, context, nextResolve) {
  if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
    for (const ext of [".js", ".ts", ".jsx", ".tsx", "/index.js", "/index.ts", "/index.jsx", "/index.tsx"]) {
      try { return nextResolve(specifier + ext, context); } catch { /* try the next extension */ }
    }
  }
  // Vite also maps a ".js" import onto its ".ts"/".jsx"/".tsx" source (lib/supabase.js -> supabase.ts).
  if (/^\.\.?\//.test(specifier) && /\.js$/.test(specifier)) {
    try { return nextResolve(specifier, context); } catch {
      for (const ext of [".ts", ".jsx", ".tsx"]) {
        try { return nextResolve(specifier.replace(/\.js$/, ext), context); } catch { /* try the next extension */ }
      }
    }
  }
  return nextResolve(specifier, context);
}, load(url, context, nextLoad) {
  if (url.startsWith("file:") || url.includes("node_modules")) {
    if (/\.css(\?.*)?$/.test(url)) return { format: "module", shortCircuit: true, source: "export default {};" };
  }
  if (url.startsWith("file:") && !url.includes("node_modules") && /\.(tsx|jsx|ts|js)$/.test(url) && url.includes("/frontend/src/")) {
    const lang = (url.match(/\.(tsx|jsx|ts|js)$/)![1]) as "tsx" | "jsx" | "ts" | "js";
    const source = readFileSync(new URL(url), "utf8").replaceAll("import.meta.env", ENV);
    return { format: "module", shortCircuit: true,
      source: transformSync(new URL(url).pathname, source, { lang, jsx: { runtime: "automatic" } }).code };
  }
  return nextLoad(url, context);
} });
const { default: TodayR5 } = await import("./TodayR5.tsx");
const { ChevronDownIcon, FlagIcon, LockIcon } = await import("../../ui/icons/index.jsx");
loader.deregister();

const locale = (lang: string, ns: string) => JSON.parse(readFileSync(new URL(`../../../../public/locales/${lang}/${ns}.json`, import.meta.url), "utf8"));
async function i18nFor(lng: string) {
  const i18n = createInstance();
  await i18n.use(ICU).init({
    lng, initAsync: false, fallbackLng: false,
    resources: { [lng]: { training: locale(lng, "training"), trainingR5: locale(lng, "trainingR5"), riderTypes: locale(lng, "riderTypes"), rider: locale(lng, "rider") } },
  });
  return i18n;
}

const today = new Date("2026-11-23T10:00:00Z");
const riders = [
  { id: "a", firstname: "Ada", lastname: "Pedersen", nationality_code: "dk", birthdate: "2002-01-01", primary_type: "sprinter", secondary_type: "rouleur", squad: "u23" },
  { id: "b", firstname: "Pieter", lastname: "Claes", nationality_code: "be", birthdate: "1997-01-01", primary_type: "cobbles", secondary_type: "rouleur" },
  { id: "c", firstname: "Marco", lastname: "Bellini", nationality_code: "it", birthdate: "1999-01-01", primary_type: "puncheur", secondary_type: null },
];
function props(over: Record<string, unknown> = {}) {
  return {
    riders, loading: false, phone: false, seasonYear: 2026, activeSeasonNumber: 3, today, todayWeekday: "mon",
    condition: { a: { form: 60, fatigue: 30, risk: 0.01 }, b: { form: 58, fatigue: 74, risk: 0.2 }, c: { form: 66, fatigue: 34, risk: 0 } },
    planFor: (id: string) => (id === "a" ? { focus: "sprint", intensity: "hard" } : id === "b" ? { focus: "cobbled_sectors", intensity: "hard" } : null),
    settledToday: null, settledGameDays: null, riderWeekPlans: {}, racingToday: { c: { race: "Ronde van Preview" } },
    forecast: null, programAssigned: {}, programCatalog: [], groups: [], fatigueDays70: { b: 2 },
    smartDefaultFocus: { a: "sprint", b: "cobbled_sectors" }, trainedToday: false, savingIds: new Set<string>(), pendingChoices: new Map(), bulkApplying: false,
    justSaved: new Set<string>(), planError: null, runError: null, decisionRows: [], fatigueRules: null, assistantPanel: null,
    bulkMessage: null, effortLevels: false,
    onPlan: async () => true, onTeam: async () => ({ failed: [] }), onPickSession: () => {}, onReset: async () => null, onClearPlan: async () => true,
    onOpenPlan: () => {}, onOpenPrograms: () => {}, onEditFatigueRule: () => {}, onOpenAssistant: () => {}, renderCard: () => null,
    ...over,
  };
}
const render = async (lng: string, over: Record<string, unknown> = {}) => {
  const i18n = await i18nFor(lng);
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(TodayR5, { r5: props(over) as never }))));
};
const rowsOf = (html: string) => html.split('data-testid="r5-row"').slice(1);

test("#9573: preview viser Hviledag ved skadepas og valgt hvile", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: today.getTime() });
  const { RIDERS, SEED_TRAINING } = await import("../../../preview/seedData.js");
  const { seedTodayR5Preview } = await import("./todayR5PreviewSeed.ts");
  const scope = globalThis as { window?: unknown };
  const before = scope.window;
  scope.window = { location: { search: "?trainingR5=1" } };
  try {
    seedTodayR5Preview();
  } finally {
    if (before === undefined) delete scope.window;
    else scope.window = before;
  }
  const rider = RIDERS.find((r) => r.id === "rider-r5-9");
  assert.ok(rider);
  const preview = {
    riders: [rider], condition: SEED_TRAINING.condition, riderWeekPlans: SEED_TRAINING.riderWeekPlans,
    planFor: (id: string) => (SEED_TRAINING.plans as Record<string, unknown>)[id] ?? null,
  };
  const [row] = rowsOf(await render("da", preview));
  assert.match(row, /data-status="injured"/);
  assert.match(row, /data-day-load="rest"[^>]*>Hviledag</);
  // Uden skaden gennemføres de planlagte pas, så dagen er ikke længere en hviledag.
  const [healthy] = rowsOf(await render("da", { ...preview, condition: {} }));
  assert.doesNotMatch(healthy, /data-day-load="rest"/);
});

test("computer: navnecellen er kun flag + navn, status staar fuldt skrevet i sin egen kolonne", async () => {
  const html = await render("da");
  const rows = rowsOf(html);
  assert.equal(rows.length, 3);
  for (const row of rows) {
    const name = row.slice(row.indexOf('data-testid="r5-name-cell"'), row.indexOf("</td>", row.indexOf('data-testid="r5-name-cell"')));
    assert.match(name, /class="fi fi-/, "flaget");
    assert.doesNotMatch(name, /r5-row-status|Høj skaderisiko|U23/, "intet andet end navnet");
  }
  assert.match(rows[0], /data-status="u23"[^>]*>U23</);
  assert.match(rows[1], /data-status="injuryRisk"[^>]*>Høj skaderisiko</);
  assert.match(rows[1], /data-status="days70"[^>]*>2 dage på 70\+</);
  assert.doesNotMatch(html, />(JR|AKAD|UDLØB|SKD)</, "andre statusmaerker forkortes ikke");
  assert.doesNotMatch(html, /\{[a-z]+\}|\{\{/i, "ICU-pladsholdere udfyldt");
});

test("computer: Traening og Indsats i hver sin kolonne; indsatsen er ordene Hvile · Let · Mellem · Haard", async () => {
  const html = await render("da");
  const head = html.slice(html.indexOf("<thead"), html.indexOf("</thead>"));
  for (const word of ["Status", "Træning", "Indsats"]) assert.match(head, new RegExp(`>${word}<`), word);
  const [first] = rowsOf(html);
  assert.equal(first.split('data-testid="r5-row-training"').length - 1, 1, "een vaelger");
  const effort = first.slice(first.indexOf('data-testid="r5-row-effort"'));
  const words = [...effort.matchAll(/aria-pressed="(?:true|false)"[^>]*>([^<]+)</g)].map((m) => m[1]).slice(0, 4);
  assert.deepEqual(words, ["Hvile", "Let", "Mellem", "Hård"]);
  assert.match(effort, /aria-pressed="true"[^>]*>Hård</, "rytterens egen dag er trykket");
  // "Din dag ..." er hverken en fast linje eller en boble oven paa naeste raekke: skjult for skaermlaeseren i raekken, synlig i den udfoldede raekke.
  const note = first.indexOf('data-testid="r5-row-note"');
  assert.ok(note > -1);
  assert.match(first.slice(Math.max(0, note - 200), note), /sr-only/);
  assert.doesNotMatch(first, /group-hover\/row:flex|top-full/, "ingen hover-boble");
  assert.match(first, /data-testid="r5-row-menu"/, "menuen yderst i raekken");
  assert.doesNotMatch(first, /Tilbage til programmet<\/button>/, "vejen tilbage bor i menuen");
});

test("assistentens dom i raekken: enig som stille ikon, forslag som eet tryk, intet paa loebsdage", async () => {
  const html = await render("da");
  const [a, b, c] = rowsOf(html);
  assert.match(a, /data-verdict="agrees"/);
  assert.match(a, /Assistenten er enig/);
  assert.match(b, /data-verdict="suggests"/);
  assert.match(b, /<button[^>]*aria-label="Assistenten foreslår [^"]+\. Tryk for at bruge det\."/);
  assert.doesNotMatch(c, /data-testid="r5-assistant"/, "loeb vinder");
  // Slukket beslutning (eller koert dag): ingen dom.
  assert.doesNotMatch(await render("da", { decisionRows: null }), /data-testid="r5-assistant"/);
});

test("telefon: kompakt kort med etiketter, ingen kolonne-overskrift, 44 px tryk", async () => {
  const html = await render("da", { phone: true });
  assert.doesNotMatch(html, /<table/, "ingen tabel paa telefonen");
  assert.match(html, /class="@container"/, "kortet bruger container query");
  const [a, b] = rowsOf(html);
  assert.match(a, /<dt[^>]*>Form<\/dt>/);
  assert.match(a, /<dt[^>]*>Træthed nu<\/dt>/);
  assert.match(b, /<dt[^>]*>Status<\/dt>/);
  assert.match(b, /Høj skaderisiko/);
  assert.match(a, /data-testid="r5-row-menu"[^>]*class="[^"]*h-11 w-11/);
  assert.match(a, /data-testid="r5-row-training"/);
  assert.match(a, /data-testid="r5-row-effort"/);
});

test("engelsk: de samme ord fuldt ud", async () => {
  const html = await render("en");
  const [first] = rowsOf(html);
  const effort = first.slice(first.indexOf('data-testid="r5-row-effort"'));
  const words = [...effort.matchAll(/aria-pressed="(?:true|false)"[^>]*>([^<]+)</g)].map((m) => m[1]).slice(0, 4);
  assert.deepEqual(words, ["Rest", "Easy", "Medium", "Hard"]);
  assert.match(html, />High injury risk</);
});

test("I dag shows the forecast rotation session without the pass number", async () => {
  const [row] = rowsOf(await render("en", {
    effortLevels: true,
    planFor: (id: string) => id === "a" ? { focus: "sprint", intensity: "easy" } : null,
    forecast: {
      available: true, riders: { a: { fatigue: 30, band: "ok", rotationSlots: [
        { session: "endurance", intensity: "hard", index: 6, length: 10 },
      ] } },
    },
  }));
  const training = row.slice(row.indexOf('data-testid="r5-row-training"'), row.indexOf('data-testid="r5-row-effort"'));
  assert.match(training, /<option[^>]*selected=""[^>]*>Long ride<\/option>/);
  assert.doesNotMatch(row, /7\/10/);
  assert.match(row, /data-testid="r5-hard-risk"/);
});

// #9157 (ejer 4/12): en rytter der koerer loeb paa een af dagens loebsdage, traener de andre.
// Hans traeningsvaelger og indsats skal staa i raekken (loebsfeltet forbliver laast); kun en
// rytter, hvis hele dag er loeb, har ingen vaelger.
const raceAllDay = { available: true, riders: { c: { fatigue: 34, band: "ok", raceSlots: [0, 1, 2, 3, 4] } } };
const raceOneDay = { available: true, riders: { c: { fatigue: 34, band: "ok", raceSlots: [2] } } };

test("#9157 computer: loeb paa een loebsdag, traening paa de andre fire kan aendres", async () => {
  const [, , c] = rowsOf(await render("en", { forecast: raceOneDay }));
  assert.match(c, /data-testid="r5-row-training"/, "traeningsvaelgeren staar i raekken");
  assert.match(c, /data-testid="r5-row-effort"/, "indsatsen staar i raekken");
});

test("#9157 computer: loeb paa alle dagens loebsdage = ingen vaelger", async () => {
  const [, , c] = rowsOf(await render("en", { forecast: raceAllDay }));
  assert.doesNotMatch(c, /data-testid="r5-row-training"/);
  assert.doesNotMatch(c, /data-testid="r5-row-effort"/);
});

test("#9157 telefon: loeb paa een loebsdag, traening paa de andre fire kan aendres", async () => {
  const [, , c] = rowsOf(await render("en", { phone: true, forecast: raceOneDay }));
  assert.match(c, /data-testid="r5-row-training"/);
  assert.match(c, /data-testid="r5-row-effort"/);
  const [, , all] = rowsOf(await render("en", { phone: true, forecast: raceAllDay }));
  assert.doesNotMatch(all, /data-testid="r5-row-training"/);
});

test("#9157 P2-a: uden prognose (indlaesning/fejl) bevares laasen for en loebsrytter", async () => {
  const [, , c] = rowsOf(await render("en", { forecast: null }));
  assert.doesNotMatch(c, /data-testid="r5-row-training"/, "skaermen ved ikke hvilke felter han traener");
  assert.match(c, /data-testid="r5-race-cell"/);
});

async function renderAllSessions(lng: string, over: Record<string, unknown>) {
  const scope = globalThis as { window?: unknown };
  const before = scope.window;
  scope.window = { localStorage: { getItem: () => "1", setItem: () => {} } };
  try {
    return await render(lng, over);
  } finally {
    if (before === undefined) delete scope.window;
    else scope.window = before;
  }
}

const iconShape = (icon: typeof FlagIcon) => renderToStaticMarkup(createElement(icon)).replace(/<\/?svg[^>]*>/g, "");

for (const phone of [false, true]) {
  const view = phone ? "telefon" : "computer";
  test(`#9631 ${view}: kun en streg i dagens belastning, intet løb i status`, async () => {
    for (const forecast of [raceOneDay, raceAllDay, null]) {
      const [, , row] = rowsOf(await render("da", { phone, forecast }));
      assert.match(row, /<span class="[^"]*text-cz-3[^"]*" data-testid="r5-race-cell">—<\/span>/);
      assert.doesNotMatch(row, /Ronde van Preview|>Løb</);
    }
  });

  test(`#9631 ${view}: neutralt etapefelt med flag, fire frie pas indtil træning`, async () => {
    for (const trainedToday of [false, true]) {
      const [, , row] = rowsOf(await renderAllSessions(phone ? "da" : "en", { phone, forecast: raceOneDay, trainedToday }));
      const sessions = row.split('data-testid="r5-sessions">')[1].split("</div></div></div>")[0];
      assert.ok(sessions.includes(iconShape(FlagIcon)));
      assert.ok(!sessions.includes(iconShape(LockIcon)));
      assert.ok(sessions.includes(`${phone ? "Etape" : "Stage"}: Ronde van Preview`));
      assert.doesNotMatch(sessions, /\bbg-cz-1\b/);
      const buttons = sessions.match(/<button\b.*?<\/button>/g) ?? [];
      assert.equal(buttons.length, trainedToday ? 0 : 4);
      for (const button of buttons) {
        assert.doesNotMatch(button, /disabled|Ronde van Preview/);
        assert.ok(button.includes(iconShape(ChevronDownIcon)));
      }
    }
  });
}

test("#9195: Alle pas aabner hver rytter som standard, Enkel lukker dem", async () => {
  const expanded = (html: string) => [...html.matchAll(/aria-expanded="(true|false)" aria-label="Sessions and details for/g)].map((m) => m[1]);
  for (const phone of [false, true]) {
    assert.deepEqual(expanded(await render("en", { phone })), ["false", "false", "false"], "Enkel");
    assert.deepEqual(expanded(await renderAllSessions("en", { phone })), ["true", "true", "true"], "Alle pas");
  }
});

// --- #9173 og #8026 · Et tryk på I dag for en rytter med eget program (ejer 16/12: "gælder kun i dag") ---
const week9173 = (entry: Record<string, unknown>) => Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, entry]));
/** Ada følger sit eget ugeprogram (Tempo) og har et gammelt fast valg (Sprint, Hård). `choice` er dagens valg. */
const ada = (choice: Record<string, unknown> | null = null, over: Record<string, unknown> = {}) => ({
  effortLevels: true, riderWeekPlans: { a: week9173({ session: "tempo", intensity: "normal" }) },
  todayChoices: { enabled: true, choices: new Map(choice ? [["a", choice]] : []) }, ...over,
});
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const partOf = (row: string, testId: string, end: string) => {
  const from = row.indexOf(`data-testid="${testId}"`);
  return from < 0 ? "" : row.slice(from, row.indexOf(end, from));
};
/** Træningsvælgerens valg som [værdi, ord]. */
const pickedOf = (row: string) => {
  const option = partOf(row, "r5-row-training", "</select>").match(/<option([^>]*selected=""[^>]*)>([^<]*)</);
  return option ? [option[1].match(/value="([^"]*)"/)?.[1], option[2]] : null;
};
const pressedOf = (row: string) => [...partOf(row, "r5-row-effort", "</td>").matchAll(/aria-pressed="true"[^>]*>([^<]+)</g)].map((m) => m[1]);
const noteOf = (row: string) => textOf(`<${partOf(row, "r5-row-note", "</td>")}`);
/** De fem pas under "Alle pas" som "Træning Indsats". */
const sessionsOf = (row: string) => (row.split('data-testid="r5-sessions">')[1] ?? "").split("</div></div></div>")[0]
  .match(/<button\b.*?<\/button>/g)?.map(textOf) ?? [];
const five = (text: string) => Array(5).fill(text);
const rowA = async (over: Record<string, unknown>) => rowsOf(await renderAllSessions("da", over))[0];

test("#9173 ID-9: uden et valg i dag viser rækken programmets pas, aldrig det gamle faste valg", async () => {
  const row = await rowA(ada());
  assert.deepEqual(pickedOf(row), ["program", "Tempo"]);
  assert.deepEqual(pressedOf(row), [], "intet er valgt i dag");
  assert.deepEqual(sessionsOf(row), five("Tempo Mellem"));
  assert.doesNotMatch(row, /Din dag|Kun i dag/);
});

test("#9173 ID-25: løb i alle fem pas: en rytter med program har intet at vælge i dag, på computer og telefon", async () => {
  const racingToday = { a: { race: "Ronde van Preview" } };
  const withRaces = (phone: boolean, raceSlots: number[]) => rowA(ada(null, { phone, racingToday, forecast: { available: true, riders: { a: { fatigue: 34, band: "ok", raceSlots } } } }));
  for (const phone of [false, true]) {
    assert.match(await withRaces(phone, [2]), /data-testid="r5-row-effort"/, "de fire frie pas kan vælges");
    assert.doesNotMatch(await withRaces(phone, [0, 1, 2, 3, 4]), /data-testid="r5-row-(training|effort)"/);
  }
});

test("#9173 ID-1: et valg i dag vises i rækken og i alle fem pas, og der står Kun i dag", async () => {
  const row = await rowA(ada({ session: "endurance" }));
  assert.deepEqual(pickedOf(row), ["endurance", "Lang tur"]);
  assert.deepEqual(pressedOf(row), ["Let"]);
  assert.deepEqual(sessionsOf(row), five("Lang tur Let"));
  assert.match(partOf(row, "r5-only-today", "</span>"), />Kun i dag$/);
  assert.match(noteOf(row), /^Kun i dag: Lang tur , Let på alle 5 pas/);
  assert.doesNotMatch(row, /Din dag/);
});

test("#9173 ID-3: kun indsatsen er valgt: programmets træning på det valgte niveau", async () => {
  const row = await rowA(ada({ session: null, effort: "easy" }));
  assert.deepEqual(pickedOf(row), ["program", "Tempo"]);
  assert.deepEqual(pressedOf(row), ["Let"]);
  assert.deepEqual(sessionsOf(row), five("Tempo Let"));
  assert.match(partOf(row, "r5-only-today", "</span>"), />Kun i dag$/);
  assert.match(noteOf(row), /^Kun i dag: Let på alle 5 pas/);
});

test("#9173 ID-6: Hvile i dag husker træningen i vælgeren, og alle pas er hvile", async () => {
  const row = await rowA(ada({ session: "rest", trainingBeforeRest: "endurance" }));
  assert.deepEqual(pickedOf(row), ["endurance", "Lang tur"]);
  assert.deepEqual(pressedOf(row), ["Hvile"]);
  assert.deepEqual(sessionsOf(row), five("Hvile Hvile"));
  assert.match(noteOf(row), /^Kun i dag: Hvile på alle 5 pas/);
  const plain = await rowA(ada({ session: "rest" }));
  assert.deepEqual(pickedOf(plain), ["rest", "Hvile"], "uden en husket træning kan Program stadig vælges");
});

test("#9173 ID-13: den gamle ugerytme viser rytterens træning på rytmens niveau, og et valg i dag går forud", async () => {
  const rhythm = { riderWeekPlans: { a: week9173({ intensity: "easy" }) } };
  const plain = await rowA(ada(null, rhythm));
  assert.deepEqual(pickedOf(plain), ["program", "Sprint"]);
  assert.deepEqual(pressedOf(plain), []);
  assert.deepEqual(sessionsOf(plain), five("Sprint Let"));
  assert.deepEqual(sessionsOf(await rowA(ada({ session: null, effort: "hard" }, rhythm))), five("Sprint Hård"));
  assert.deepEqual(sessionsOf(await rowA(ada(null, { riderWeekPlans: { a: week9173({ intensity: "rest" }) } }))), five("Hvile Hvile"));
});

const chosenHard = { session: "threshold", effort: "hard" };
const limitTook = (over: Record<string, unknown>) => ({
  available: true, riders: { a: { fatigue: 82, band: "risk", raceSlots: [], dateOverride: { ...chosenHard, ...over } } },
});
const rests = { session: "rest", intensity: "rest" };

for (const phone of [false, true]) {
  const where = phone ? "telefon" : "computer";
  test(`#9173 ${where}, ID-31 og F4: tager grænsen hele valget, siger rækken det med det samme og aldrig Gemt`, async () => {
    const forecast = limitTook({ outcome: "fatigue_rule", some: false, limitSlots: { 0: rests, 1: rests, 2: rests, 3: rests, 4: rests } });
    const row = await rowA(ada(chosenHard, { phone, forecast, justSaved: new Set(["a"]) }));
    assert.match(partOf(row, "r5-today-line", "</span>"), />Erstattet af din træthedsgrænse\.$/);
    assert.doesNotMatch(row, /r5-saved/);
    assert.deepEqual(pickedOf(row), ["threshold", "Tærskel"], "valget står, så et tryk mere kan gå forud for grænsen");
    assert.deepEqual(sessionsOf(row), five("Hvile Hvile"), "alle fem pas viser det, der trænes");
  });

  test(`#9173 ${where}, ID-29: løb og grænse tager hver sit, resten kører, og valget er gemt`, async () => {
    const forecast = limitTook({ outcome: "race", some: true, limited: true, limitSlots: { 3: rests, 4: rests } });
    forecast.riders.a.raceSlots = [2] as never;
    const row = await rowA(ada(chosenHard, { phone, forecast, racingToday: { a: { race: "Ronde van Preview" } }, justSaved: new Set(["a"]) }));
    assert.match(row, />Løb i nogle felter, valget i resten\.</);
    assert.match(row, />Din træthedsgrænse i nogle felter, valget i resten\.</);
    assert.match(row, /r5-saved/);
    assert.deepEqual(sessionsOf(row), ["Tærskel Hård", "Tærskel Hård", "Hvile Hvile", "Hvile Hvile"]);
  });

  test(`#9173 ${where}, ID-43: kan dagens valg ikke gemmes, er knapperne væk for ryttere med program, og kun for dem`, async () => {
    const [a, b] = rowsOf(await render("da", ada(null, { phone, todayChoices: { enabled: false, choices: null } })));
    assert.doesNotMatch(a, /r5-row-training|r5-row-effort/);
    assert.match(textOf(a), /Egen plan: Mellem/, "dagen står der stadig");
    assert.match(b, /r5-row-training/);
    assert.match(b, /r5-row-effort/);
  });

  test(`#9173 ${where}: knapperne venter, til I dag ved, om der er et valg; kan det ikke hentes, virker de`, async () => {
    const waiting = rowsOf(await render("da", ada(null, { phone, todayChoices: { enabled: null, choices: null } })));
    assert.match(waiting[0], /<select disabled=""/);
    assert.doesNotMatch(waiting[1], /<select disabled=""/, "uden program er der intet at vente på");
    const failed = rowsOf(await render("da", ada(null, { phone, todayChoices: { enabled: true, choices: null }, forecast: limitTook({ outcome: "trained", some: false }) })));
    assert.doesNotMatch(failed[0], /<select disabled=""/);
    assert.deepEqual(pickedOf(failed[0]), ["threshold", "Tærskel"], "så kommer valget fra prognosen");
  });
}

test("#9173 ID-15 og ID-17: uden program er rækken som før; et ældre valg for i dag vises som Kun i dag", async () => {
  const none = { effortLevels: true, todayChoices: { enabled: true, choices: new Map() } };
  const plain = await rowA(none);
  assert.deepEqual([pickedOf(plain), pressedOf(plain)], [["sprint", "Sprint"], ["Hård"]]);
  assert.match(noteOf(plain), /^Din dag: Sprint , Hård på alle 5 pas/);
  assert.doesNotMatch(plain, /Kun i dag/);
  const dated = await rowA({ ...none, todayChoices: { enabled: true, choices: new Map([["a", { session: "rest" }]]) } });
  assert.deepEqual([pickedOf(dated), pressedOf(dated)], [["rest", "Hvile"], ["Hvile"]]);
  assert.match(noteOf(dated), /^Kun i dag: Hvile på alle 5 pas/);
});

test("#9173 ID-28: skadet hele dagen er der intet at vælge og intet Gemt; med to skadede pas får resten valget", async () => {
  const injuredFor = (raceDays: number) => ada({ session: "endurance" }, {
    condition: { a: { form: 60, fatigue: 30, risk: 0, injured_until: "2026-12-02", injury_race_days_left: raceDays } }, justSaved: new Set(["a"]),
  });
  assert.doesNotMatch(await rowA(injuredFor(9)), /r5-row-training|r5-row-effort|r5-saved|r5-only-today/);
  const part = await rowA(injuredFor(2));
  assert.deepEqual(sessionsOf(part), Array(3).fill("Lang tur Let"));
  assert.match(noteOf(part), /^Kun i dag: Skadet på pas 1 til 2, Lang tur , Let på pas 3 til 5/);
});

test("#9173: navnecellen er stadig kun flag og navn, og vejen tilbage står i menuen (ejer 23/11)", async () => {
  const row = await rowA(ada({ session: "endurance" }));
  assert.equal(textOf(`<${partOf(row, "r5-name-cell", "</td>")}`), "Ada Pedersen");
  assert.doesNotMatch(row, /Tilbage til programmet/);
});

// Serveren regner `risk` af det faste valg og `risk_hard` af et hårdt pas ved samme træthed. Motoren regner risikoen af det, rytteren træner.
test("#9173 F3: Høj skaderisiko følger det, rytteren træner i dag, på computer og telefon", async () => {
  const RISK = /data-status="injuryRisk"/;
  const tired = { a: { form: 60, fatigue: 84, risk: 0.08, risk_hard: 0.08 } };
  const fixedEasy = { condition: { a: { ...tired.a, risk: 0 } }, planFor: () => ({ focus: "sprint", intensity: "easy" }) };
  const hardWeek = { riderWeekPlans: { a: week9173({ session: "threshold", intensity: "hard" }) } };
  for (const phone of [false, true]) {
    const row = (choice: Record<string, unknown> | null, over: Record<string, unknown> = {}) => rowA(ada(choice, { phone, condition: tired, ...over }));
    assert.doesNotMatch(await row({ session: "rest" }), RISK, "Hvile i dag fjerner risikoen, selv om det faste valg er Hård");
    assert.doesNotMatch(await row({ session: null, effort: "easy" }), RISK, "Let i dag gør det samme");
    assert.doesNotMatch(await row(null), RISK, "programmet er Mellem i dag");
    assert.match(await row({ session: "threshold", effort: "hard" }, fixedEasy), RISK, "Hård i dag viser den, selv om det faste valg er Let");
    assert.match(await row(null, { ...fixedEasy, ...hardWeek }), RISK, "det gør et hårdt program også");
    assert.match(await row(null, { riderWeekPlans: {} }), RISK, "uden program er det faste valg dagens træning");
    assert.doesNotMatch(await row({ session: "threshold", effort: "hard" }, { condition: { a: { form: 60, fatigue: 40, risk: 0, risk_hard: 0 } } }), RISK, "en frisk rytter");
  }
});

test("#9173 F3: ordet kræver, at dagen som helhed er hård nok: ét hårdt pas ud af fem, eller en dag, grænsen tager, viser det ikke", async () => {
  const RISK = /data-status="injuryRisk"/;
  const tired = { a: { form: 60, fatigue: 84, risk: 0, risk_hard: 0.08 } };
  const slots = (...hard: number[]) => week9173({ session: "endurance", intensity: "easy", slots: Object.fromEntries(hard.map((slot) => [slot, "threshold"])) });
  const limit = (...taken: number[]) => ({ available: true, riders: { a: { fatigue: 70, band: "risk", raceSlots: [], limitSlots: Object.fromEntries(taken.map((slot) => [slot, rests])) } } });
  const hardWeek = { a: week9173({ session: "threshold", intensity: "hard" }) };
  for (const phone of [false, true]) {
    const row = (over: Record<string, unknown>) => rowA(ada(null, { phone, condition: tired, effortLevels: false, ...over }));
    assert.doesNotMatch(await row({ riderWeekPlans: { a: slots(0) } }), RISK, "ét hårdt pas");
    assert.match(await row({ riderWeekPlans: { a: slots(0, 1, 2, 3) } }), RISK, "fire hårde pas");
    assert.match(await row({ riderWeekPlans: hardWeek }), RISK, "en hård dag uden en grænse");
    assert.doesNotMatch(await row({ riderWeekPlans: hardWeek, forecast: limit(0, 1, 2, 3, 4) }), RISK, "træthedsgrænsen tager hele dagen");
    assert.match(await row({ riderWeekPlans: hardWeek, forecast: limit(4) }), RISK, "grænsen tager kun det sidste pas");
  }
});

test("#9173: assistenten foreslår kun restitution, når dagens valg er hårdt", async () => {
  const rider = (choice: Record<string, unknown> | null, over: Record<string, unknown> = {}) => rowA({
    effortLevels: true, condition: { a: { form: 60, fatigue: 84, risk: 0.08, risk_hard: 0.08 } },
    todayChoices: { enabled: true, choices: new Map(choice ? [["a", choice]] : []) }, ...over,
  });
  const limited = { available: true, riders: { a: { fatigue: 70, band: "risk", raceSlots: [], limitSlots: Object.fromEntries([0, 1, 2, 3, 4].map((slot) => [slot, rests])) } } };
  assert.doesNotMatch(await rider(null, { forecast: limited }), /data-verdict="suggests"/, "træthedsgrænsen giver ham allerede en rolig dag");
  assert.match(await rider(null), /data-verdict="suggests"/, "det faste valg er Hård");
  assert.match(await rider({ session: "threshold", effort: "hard" }), /data-verdict="suggests"/);
  for (const calm of [{ session: "rest" }, { session: null, effort: "easy" }]) assert.doesNotMatch(await rider(calm), /data-verdict="suggests"/);
});
