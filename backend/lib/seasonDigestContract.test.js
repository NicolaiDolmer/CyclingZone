// #9514 · Indbakken samler sæsonskiftets beskeder ud fra de rækker, backenden
// skriver. Prøven kører de rigtige afsendere, både i det samlede skift
// (cutover) og i det gamle forløb, så et ændret felt ikke stille bryder samlingen.
import test from "node:test";
import assert from "node:assert/strict";
import { emitSeasonEndedNotifications, emitSeasonStartedNotifications } from "./seasonTransition.js";
import { buildContractRosterNotification } from "./contractNoticeRoster.js";
import { buildSquadBelowMinimumNotification } from "./squadBelowMinimumCheck.js";
import { buildMandateOpeningNotice } from "./boardMandateEngine.js";
import { buildInboxEntries } from "../../frontend/src/lib/inboxDigests.ts";
import { resolveAggregateLink } from "../../frontend/src/components/notifications/aggregateLink.ts";
import { SEASON_BOARD_CODES as INBOX_SEASON_BOARD_CODES } from "../../frontend/src/lib/inboxDigestGroups.ts";
import { SEASON_BOARD_CODES } from "./seasonDigestText.js";

test("#9514: push og Indbakken regner de samme bestyrelsesbeskeder til skiftet", () => {
  assert.deepEqual([...SEASON_BOARD_CODES].sort(), [...INBOX_SEASON_BOARD_CODES].sort());
});

const team = { id: "team-1", user_id: "user-1", division: 3 };
const rider = (firstname, squad = "senior") => ({ firstname, lastname: "Prøve", squad, market_value: 1000 });

for (const cutover of [false, true]) {
  test(`#9514: skiftets beskeder bliver til tre linjer (${cutover ? "samlet skift" : "gammelt forløb"})`, async () => {
    const rows = [];
    const add = ({ type, metadata, relatedId = null }) => rows.push({
      id: `n${rows.length}`, type, related_id: relatedId, metadata, is_read: false, created_at: "2026-12-26T09:00:00.000Z",
    });
    const notify = async (payload) => { add(payload); return { delivered: true }; };

    add(buildContractRosterNotification({ riders: [rider("Ada"), rider("Bo")], seasonNumber: 6, released: true }));
    await emitSeasonEndedNotifications({
      supabase: null, endedSeason: { id: "s6", number: 6 }, humanTeams: [team], notify, cutover,
      isDivisionMovementSkipped: async () => false,
      loadPersonalization: async () => new Map([[team.id, { rank: 1, poolSize: 24, division: 4, points: 900, prize: 1000, nextDivision: 3 }]]),
    });
    add(buildContractRosterNotification({ riders: [rider("Cy"), rider("Di"), rider("Ea", "u23")], seasonNumber: 7 }));
    add(buildSquadBelowMinimumNotification({ activeRiders: 4, squad: "junior", teamId: team.id, seasonNumber: 7 }));
    add({ type: "board_update", ...buildMandateOpeningNotice({ seasonNumber: 7, days: 5 }) });
    await emitSeasonStartedNotifications({
      supabase: null, toSeason: { id: "s7", number: 7 }, humanTeams: [team], notify, cutover,
      loadSponsorPayouts: async () => new Map([[team.id, 486864]]),
    });

    assert.equal(rows.length, 6);
    const entries = buildInboxEntries(rows, { season: true });
    const digests = entries.map((entry) => entry.digest);
    const linkOf = (kind) => resolveAggregateLink(entries.find((entry) => entry.group === kind), "/forkert");
    assert.equal(linkOf("season_change"), "/seasons/s6");
    assert.equal(linkOf("board_meeting"), "/board/meeting");
    const { squadPromotions: _none, ...season } = digests.find((digest) => digest?.kind === "season_change");
    assert.deepEqual(season, {
      kind: "season_change", link: "/seasons", ended: 6, started: 7, rank: 1, poolSize: 24,
      division: 4, nextDivision: 3, moved: null, sponsorAmount: 486864, ridersLeft: 2, contractsExpiring: 3,
    });
    assert.deepEqual(digests.find((digest) => digest?.kind === "board_meeting"), { kind: "board_meeting", days: 5 });
    assert.deepEqual(digests.find((digest) => digest?.kind === "squad_missing")?.squads, [{ squad: "junior", count: 4, min: 6 }]);
    assert.equal(digests.length, 3);
  });
}
