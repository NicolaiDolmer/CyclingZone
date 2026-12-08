import { test, expect } from "./e2e-base.js";
import {
  installNetworkMocks, stabilizePage, login, json, corsHeaders, TEST_TEAM, RIDERS,
} from "./fixtures.js";

// #4851: R5 rider details and the rider profile show the score and its history.

const SCORED = {
  ...RIDERS[0],
  id: "rider-4851-scored",
  firstname: "Jonas",
  lastname: "Holm",
  team_id: TEST_TEAM.id,
  is_academy: false,
};

const RACING = {
  ...RIDERS[0],
  id: "rider-4851-racing",
  firstname: "Petter",
  lastname: "Iversen",
  team_id: TEST_TEAM.id,
  is_academy: false,
};

const RESTING = {
  ...RIDERS[0],
  id: "rider-4851-resting",
  firstname: "Aksel",
  lastname: "Krogh",
  team_id: TEST_TEAM.id,
  is_academy: false,
};

const SQUAD = [SCORED, RACING, RESTING];

// Rytterprofilen slaar rytteren op paa id (`?id=eq.<id>`) og viser kun
// traeningsfanen for EGNE ryttere. Det opslag falder tilbage til
// installNetworkMocks, som kun kender fixturens egne ryttere — profil-testene
// bruger derfor RIDERS[0] i stedet for en af de tre roster-ryttere ovenfor.
const PROFILE_RIDER = RIDERS[0];

// De sidste 7 loebsdage med ET hul (loebsdagen). Kurven skal tegne segmenter,
// ikke een polyline hen over hullet.
const SPARK = [
  { date: "2026-09-08", score: 41, raceDay: false },
  { date: "2026-09-09", score: 55, raceDay: false },
  { date: "2026-09-10", score: null, raceDay: true },
  { date: "2026-09-11", score: 49, raceDay: false },
  { date: "2026-09-12", score: 58, raceDay: false },
  { date: "2026-09-13", score: 66, raceDay: false },
  { date: "2026-09-14", score: 72, raceDay: false },
];

// De TRE tilstande paa een gang: et tal, en loebsdag uden tal, og en dag helt
// uden maaling. En rytter pr. tilstand, saa en raekke aldrig kan forveksles
// med en anden.
const TRAINING_SCORE = {
  [SCORED.id]: {
    today: 72,
    todayIsRaceDay: false,
    todaySession: "vo2max",
    spark: SPARK,
    avg: 57,
    best: 72,
    days: 23,
    contributions: [
      { key: "focusMatch", points: 9, direction: "up" },
      { key: "condition", points: -4, direction: "down" },
    ],
  },
  [RACING.id]: {
    today: null,
    todayIsRaceDay: true,
    todaySession: null,
    spark: SPARK,
    avg: 51,
    best: 66,
    days: 19,
    contributions: [],
  },
  // Hviledag: ingen score, ingen kurve, ingen gennemsnit. Det er kortets
  // TOMME tilstand — den maa ikke falde tilbage til den boks den erstattede.
  [RESTING.id]: {
    today: null,
    todayIsRaceDay: false,
    todaySession: null,
    spark: [],
    avg: null,
    best: null,
    days: 0,
    contributions: [],
  },
  [PROFILE_RIDER.id]: {
    today: 72,
    todayIsRaceDay: false,
    todaySession: "vo2max",
    spark: SPARK,
    avg: 57,
    best: 66,
    days: 23,
    contributions: [
      { key: "focusMatch", points: 9, direction: "up" },
      { key: "condition", points: -4, direction: "down" },
    ],
  },
};

// Samme svar, men UDEN en raekke for profil-rytteren. Det er den tilstand
// serveren leverer for en rytter der ikke har en maalt dag endnu:
// RiderTrainingTab sender `{}` videre, og kortet skal staa med sin tomme form.
const TRAINING_SCORE_WITHOUT_PROFILE_RIDER = Object.fromEntries(
  Object.entries(TRAINING_SCORE).filter(([id]) => id !== PROFILE_RIDER.id),
);

function trainingMe({ withScore = true, mobileTable = false, score = TRAINING_SCORE } = {}) {
  const body = {
    enabled: true,
    betaTester: true,
    teamId: TEST_TEAM.id,
    slots: { total: null, used: SQUAD.length, remaining: null },
    focuses: ["vo2max", "threshold", "sprint", "endurance", "technique", "aero"],
    intensities: ["easy", "normal", "hard", "rest"],
    plans: {
      [SCORED.id]: { focus: "vo2max", intensity: "hard" },
      [RACING.id]: { focus: "endurance", intensity: "normal" },
      [RESTING.id]: { focus: "endurance", intensity: "rest" },
    },
    condition: {
      [SCORED.id]: { form: 71, fatigue: 28, injured_until: null, risk: 0 },
      [RACING.id]: { form: 64, fatigue: 41, injured_until: null, risk: 0 },
      [RESTING.id]: { form: 52, fatigue: 63, injured_until: null, risk: 0 },
    },
    progress: {},
    capped: {},
    trainability: {},
    smartDefaultFocus: {},
    weekPlan: null,
    riderWeekPlans: {},
    todayRun: null,
    mobileTable,
  };
  // Flaget OFF = feltet er slet ikke i svaret (backend udelader det). At sende
  // `trainingScore: null` ville teste en kontrakt serveren ikke har.
  if (withScore) body.trainingScore = score;
  return body;
}

async function mockTraining(page, options) {
  await page.route("**/rest/v1/riders**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    const url = request.url();
    // Kun holdets roster-query overtages; rytterprofilens enkelt-opslag
    // (id=eq.<uuid>) falder tilbage til installNetworkMocks' egen form.
    if (request.method() === "GET" && !/[?&]id=eq\./.test(url)) return json(route, SQUAD);
    return route.fallback();
  });
  await page.route("**/api/training/me**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    return json(route, trainingMe(options));
  });
}

test.beforeEach(async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
});

// Score is available in the R5 rider detail and on the profile.
test("#4851 desktop R5: score and curve are in the rider detail", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockTraining(page, { withScore: true });
  await login(page);
  await page.goto("/training");

  const row = page.getByTestId("r5-row").filter({ hasText: "Jonas Holm" });
  await row.getByRole("button", { name: "Pas og detaljer for Jonas Holm", exact: true }).click();
  const score = page.locator("[id^=r5-card-]").getByTestId("training-mobile-score");
  await expect(score.getByText("72", { exact: true })).toBeVisible();
  await expect(score.getByRole("img", { name: /Træningsscore, seneste 7 dage/i })).toBeVisible();
});

// ── 3. Rytterprofilens kort ─────────────────────────────────────────────────

test("#4851 profilkortet viser dagens tal, gennemsnit og bedste", async ({ page }) => {
  await mockTraining(page, { withScore: true });
  await login(page);
  await page.goto(`/riders/${PROFILE_RIDER.id}?tab=training`);

  const card = page.locator('[data-testid="rider-training-score-card"]');
  await expect(card).toBeVisible();
  await expect(card.getByText("72", { exact: true })).toBeVisible();
  // Gennemsnit og bedste over 30 loebsdage — ejer-beslutning 6 (6/9).
  await expect(card.getByText("57", { exact: true })).toBeVisible();
  await expect(card.getByText("66", { exact: true })).toBeVisible();
  // Kurven: loebsdagen efterlader et hul, saa den tegnes som segmenter.
  await expect(card.getByRole("img", { name: /Træningsscore, seneste 7 dage/i })).toBeVisible();
});

test("#4851 profilkortets TOMME tilstand: streg, ikke et maalt nul", async ({ page }) => {
  // Flaget er ON, men rytteren har ingen maalt dag — serveren udelader hans
  // raekke, og RiderTrainingTab sender `{}` videre.
  await mockTraining(page, { withScore: true, score: TRAINING_SCORE_WITHOUT_PROFILE_RIDER });
  await login(page);
  await page.goto(`/riders/${PROFILE_RIDER.id}?tab=training`);

  const card = page.locator('[data-testid="rider-training-score-card"]');
  await expect(card).toBeVisible();
  // Ingen score, ingen kurve. Kortet maa ikke vise et 0 og maa ikke falde
  // tilbage til den 30-dages-boks det erstattede.
  await expect(card.getByText("—").first()).toBeVisible();
  await expect(card.getByText("0", { exact: true })).toHaveCount(0);
  await expect(card.getByRole("img", { name: /Træningsscore, seneste 7 dage/i })).toHaveCount(0);
});

// ── 4. Mobilvisningen ───────────────────────────────────────────────────────

// #6030: telefonens Today er række-listen (TodayRowsMobile) for alle, siden
// training_program_cells gik on 1/10. Den gamle mobil-tabel med Score-kolonne
// er slettet; scoren står i rytterens kort.
test("#4851 mobil: tal + kurve i rytterens kort", async ({ page }) => {
  await mockTraining(page, { withScore: true, mobileTable: true });
  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/training");

  const holm = page.getByTestId("r5-row").filter({ hasText: /Holm/ });
  await holm.first().waitFor();

  // Ingen rytter er foldet ud ved indlæsning, så trykket er også det der
  // åbner kortet (ejer 21/9, #3643).
  await expect(page.locator('[data-testid="training-mobile-score"]')).toHaveCount(0);
  await holm.first().getByTestId("r5-row-toggle").click();
  const scoreBlock = page.locator('[data-testid="training-mobile-score"]');
  await expect(scoreBlock).toBeVisible();
  await expect(scoreBlock.getByText("72", { exact: true })).toBeVisible();
  await expect(scoreBlock.getByRole("img", { name: /Træningsscore, seneste 7 dage/i })).toBeVisible();
});

test("#4851 mobil, flag off: ingen score-blok i kortet", async ({ page }) => {
  await mockTraining(page, { withScore: false, mobileTable: true });
  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/training");

  const holm = page.getByTestId("r5-row").filter({ hasText: /Holm/ });
  await holm.first().waitFor();
  // Kortet er lukket ved indlaesning, saa rytteren foldes ud FOERST, saa
  // maalingen siger noget om flaget og ikke om udgangstilstanden.
  await holm.first().getByTestId("r5-row-toggle").click();
  await expect(page.locator("[id^=r5-card-]")).toHaveCount(1);
  await expect(page.locator('[data-testid="training-mobile-score"]')).toHaveCount(0);
});
