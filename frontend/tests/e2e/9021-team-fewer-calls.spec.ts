// #9021 · Mit hold åbnet direkte: siden venter ikke på et brugeropslag og læser holdet én gang
// sammen med rammen. Bud læses stadig før truppen (#9492).
import { expect, test } from "./e2e-base.js";
import { installNetworkMocks, login, stabilizePage, TEST_TEAM } from "./fixtures.js";

test("#9021 Mit hold: intet brugeropslag, ét holdopslag, og bud før trup", async ({ page }) => {
  await stabilizePage(page);
  await installNetworkMocks(page);
  await login(page);
  const calls: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") return;
    const url = decodeURIComponent(request.url());
    if (url.includes("/auth/v1/user")) calls.push("bruger");
    else if (url.includes("/rest/v1/teams?select=*&user_id=")) calls.push("hold");
    // Sidens egen læsning af bud; rammen har et opslag med samme filter til saldoen.
    else if (url.includes("reservation_squad") && url.includes(`current_bidder_id=eq.${TEST_TEAM.id}`)) calls.push("bud");
    else if (url.includes("/rest/v1/riders?") && url.includes(`team_id=eq.${TEST_TEAM.id}`)) calls.push("trup");
  });
  await page.goto("/team");
  await expect(page.getByRole("tab", { name: /^Trup \d+\/\d+$/ })).toBeVisible({ timeout: 20_000 });
  const beforeSquad = calls.slice(0, calls.indexOf("trup"));
  expect(beforeSquad.filter((c) => c === "hold")).toHaveLength(1);
  expect(beforeSquad).not.toContain("bruger");
  expect(beforeSquad).toContain("bud");
});
