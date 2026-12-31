import test from "node:test";
import assert from "node:assert/strict";

import { openAnnualMeetings, processMandateAutoAcceptCron } from "./boardMandateAutoAccept.js";

// ── Fake-supabase: board_mandates(status=proposed) + teams + users, plus alt
// signMandate (boardMandateMeeting.js) selv rører når den kaldes med Keep på
// alt — samme tabel-sæt som boardMandateMeeting.test.js's mock. ────────────
function makeCronSupabase({
  flagValue = "on", mandates = [], teams = [], users = [], notifications = [], boardMembers = [], seasons = [],
  omitParkedAt = false,
} = {}) {
  const state = { mandates: [...mandates], events: [], boardProfiles: [], notificationQueries: [], notifications: [...notifications], stampUpdates: [] };

  function selectChain(rows) {
    const filters = {};
    const chain = {
      eq(col, value) { filters[col] = value; return chain; },
      in(col, values) { filters[`__in:${col}`] = values; return chain; },
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => {
        const list = applyFilters(rows, filters);
        return { data: list[0] ?? null, error: null };
      },
      then: (resolve) => resolve({ data: applyFilters(rows, filters), error: null }),
    };
    return chain;
  }
  function applyFilters(rows, filters) {
    return rows.filter((r) => Object.entries(filters).every(([k, v]) => {
      if (k.startsWith("__in:")) return v.includes(r[k.slice(5)]);
      if (k.startsWith("__is:")) return (r[k.slice(5)] ?? null) === v;
      return r[k] === v;
    }));
  }

  return {
    _state: state,
    from(table) {
      if (table === "app_config") {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { value: flagValue }, error: null }) }) }) };
      }
      if (table === "board_mandates") {
        return {
          select: () => selectChain(state.mandates),
          update(payload) {
            const filters = {};
            if (Object.keys(payload).some((k) => k.endsWith("_notified_at"))) state.stampUpdates.push(payload);
            const chain = {
              eq(col, value) { filters[col] = value; return chain; },
              is(col, value) { filters[`__is:${col}`] = value; return chain; },
              select: () => ({
                then: (resolve) => {
                  const matched = applyFilters(state.mandates, filters);
                  matched.forEach((m) => Object.assign(m, payload));
                  resolve({ data: matched.map((m) => ({ id: m.id })), error: null });
                },
              }),
              then: (resolve) => {
                applyFilters(state.mandates, filters).forEach((m) => Object.assign(m, payload));
                resolve({ error: null });
              },
            };
            return chain;
          },
        };
      }
      // #8110 · Postgres leverer altid parked_at; et fixture uden feltet får null.
      // omitParkedAt simulerer et opslag, hvor kolonnen ikke kom med.
      if (table === "teams") {
        const rows = omitParkedAt
          ? teams.map(({ parked_at: _omit, ...rest }) => rest)
          : teams.map((t) => ({ parked_at: null, ...t }));
        return { select: () => selectChain(rows) };
      }
      if (table === "users") return { select: () => selectChain(users) };
      if (table === "teams_single") return null;
      // Tabeller signMandate/buildBoardRoomPayload rører ved fuld underskrift —
      // holdt minimale/tomme, testene her fokuserer på cron-beslutningen.
      if (table === "board_relations") return { select: () => selectChain([{ team_id: mandates[0]?.team_id, confidence: 55, category_scores: {} }]) };
      if (table === "team_board_members") return { select: () => ({ eq: async () => ({ data: boardMembers, error: null }) }) };
      // #5752 · cronens fallback slår åbnings-notitsen op før den sender.
      if (table === "notifications") {
        return {
          select: () => {
            const filters = {};
            const chain = {
              eq(col, value) { filters[col] = value; return chain; },
              limit: () => chain,
              then: (resolve) => {
                state.notificationQueries.push({ ...filters });
                const rows = state.notifications.filter((n) => Object.entries(filters).every(([k, v]) => (
                  k === "metadata->>titleCode" ? n.metadata?.titleCode === v : n[k] === v
                )));
                resolve({ data: rows.map((n) => ({ id: n.id })), error: null });
              },
            };
            return chain;
          },
        };
      }
      if (table === "board_vision_milestones") {
        const chain = { eq: () => chain, order: () => chain, limit: () => chain, maybeSingle: async () => ({ data: null, error: null }), then: (resolve) => resolve({ data: [], error: null }) };
        return { select: () => chain };
      }
      if (table === "board_satisfaction_events") {
        const chain = { eq: () => chain, or: () => chain, order: () => chain, limit: () => chain, then: (resolve) => resolve({ data: state.events, error: null }) };
        return { select: () => chain, insert: async (payload) => { state.events.push(payload); return { error: null }; } };
      }
      if (table === "board_profiles") {
        return {
          select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
          upsert: () => ({ select: () => ({ single: async () => { state.boardProfiles.push({}); return { data: { id: "bp-1" }, error: null }; } }) }),
        };
      }
      if (table === "seasons") {
        // #6773 · isMandateSeasonEnded slår op på id/number; uden fixtures
        // findes sæsonen ikke (= ikke afsluttet), som før.
        return { select: () => ({
          ...selectChain(seasons),
          // #9950 · sæsonen før planens: ingen i denne fixture (nyt hold).
          lt: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
        }) };
      }
      if (table === "riders") return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
      if (table === "season_standings") {
        const chain = { eq: () => chain, order: () => chain, limit: () => chain, maybeSingle: async () => ({ data: null, error: null }) };
        return { select: () => chain };
      }
      if (table === "loans") {
        const chain = { eq: () => chain, then: (resolve) => resolve({ count: 0, error: null }) };
        return { select: () => chain };
      }
      // #4557 (overblik + faner) · boardRoom.js laeser nu ogsaa lag 6
      // (bonustilbuddet) til den payload signMandate returnerer. Ingen
      // bonus-raekker i auto-accept-fixturen: tom liste.
      if (table === "board_consequences") {
        const chain = {
          eq: () => chain,
          in: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => ({ data: null, error: null }),
          then: (resolve) => resolve({ data: [], error: null }),
        };
        return { select: () => chain };
      }
      throw new Error(`uventet tabel i test: ${table}`);
    },
  };
}

function makeNotifyUser(deliveredLog) {
  return async (args) => { deliveredLog.push(args); return { delivered: true }; };
}

test("processMandateAutoAcceptCron: kill-switch off → no-op, ingen queries udover flag-tjek", async () => {
  const supabase = makeCronSupabase({ flagValue: "off" });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified) });
  assert.deepEqual(result, { mandates_checked: 0, reminders_sent: 0, auto_accepted: 0, lapsed_ended_season: 0, errors: 0, parked_teams_skipped: 0 });
  assert.equal(notified.length, 0);
});

test("processMandateAutoAcceptCron: ingen proposed mandater → no-op", async () => {
  const supabase = makeCronSupabase({ flagValue: "on", mandates: [] });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified) });
  assert.equal(result.mandates_checked, 0);
});

test("processMandateAutoAcceptCron: dag 0 uden notits fra sæsonskiftet → cronen sender åbnings-notitsen (fallback)", async () => {
  const now = new Date("2026-09-03T12:00:00Z");
  const supabase = makeCronSupabase({
    flagValue: "on",
    mandates: [{ id: "m1", team_id: "t1", season_number: 4, status: "proposed", proposed_at: now.toISOString(), auto_accept_deadline: null }],
    teams: [{ id: "t1", user_id: "u1", name: "Team 1", team_dna_key: null }],
    users: [{ id: "u1", last_seen: null }],
    boardMembers: [{ archetype_key: "sponsoraten", is_chairman: true }],
  });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(result.reminders_sent, 1);
  assert.equal(result.auto_accepted, 0);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].type, "board_update");
  assert.equal(notified[0].relatedId, "m1");
  assert.equal(notified[0].metadata.titleCode, "notif.boardMandateOpened.title");
  assert.equal(notified[0].metadata.messageCode, "notif.boardMandateOpened.messageWithChairman");
  assert.equal(notified[0].metadata.messageParams.season, 4);
  assert.equal(notified[0].metadata.messageParams.days, 5, "korte vindue, dag 0 → 5 dage");
  assert.ok(notified[0].metadata.messageParams.chairman, "formandens navn er med");
  assert.deepEqual(supabase._state.notificationQueries[0], {
    user_id: "u1",
    type: "board_update",
    related_id: "m1",
    "metadata->>titleCode": "notif.boardMandateOpened.title",
  });
});

test("#5752 processMandateAutoAcceptCron: sæsonskiftet har allerede sendt notitsen → cronen sender IKKE igen", async () => {
  const proposedAt = new Date("2026-09-27T10:00:00Z");
  const now = new Date(proposedAt.getTime() + 30 * 60 * 1000); // næste cron-tick, 30 min efter skiftet
  const supabase = makeCronSupabase({
    flagValue: "on",
    mandates: [{ id: "m1", team_id: "t1", season_number: 5, status: "proposed", proposed_at: proposedAt.toISOString(), auto_accept_deadline: null }],
    teams: [{ id: "t1", user_id: "u1", name: "Team 1", team_dna_key: null }],
    users: [{ id: "u1", last_seen: null }],
    boardMembers: [{ archetype_key: "sponsoraten", is_chairman: true }],
    // Den notits advanceMandateAtSeasonEnd skrev i skifte-minuttet — anden
    // tekst ("5 days") end cronen ville skrive nu, så 24t-tekst-dedup'en i
    // notifyUser ville IKKE have fanget den.
    notifications: [{
      id: "n1", user_id: "u1", type: "board_update", related_id: "m1",
      metadata: { titleCode: "notif.boardMandateOpened.title" },
    }],
  });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(notified.length, 0, "ingen dobbelt-notits");
  assert.equal(result.reminders_sent, 0);
  assert.equal(result.errors, 0);
});

test("#5752 processMandateAutoAcceptCron: en anden managers notits på samme mandat-id tæller ikke", async () => {
  const now = new Date("2026-09-03T12:00:00Z");
  const supabase = makeCronSupabase({
    flagValue: "on",
    mandates: [{ id: "m1", team_id: "t1", season_number: 4, status: "proposed", proposed_at: now.toISOString(), auto_accept_deadline: null }],
    teams: [{ id: "t1", user_id: "u1", name: "Team 1", team_dna_key: null }],
    users: [{ id: "u1", last_seen: null }],
    notifications: [{
      id: "n1", user_id: "u-other", type: "board_update", related_id: "m1",
      metadata: { titleCode: "notif.boardMandateOpened.title" },
    }],
  });
  const notified = [];
  await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(notified.length, 1);
  assert.equal(notified[0].metadata.messageCode, "notif.boardMandateOpened.messageNoChairman", "ingen bestyrelse → navneløs variant");
});

test("processMandateAutoAcceptCron: dag 5 (forladt konto, korte tærskler) → bestyrelsen underskriver Keep-på-alt", async () => {
  const openedAt = new Date("2026-09-03T00:00:00Z");
  const now = new Date(openedAt.getTime() + 5 * 24 * 60 * 60 * 1000 + 1000);
  const supabase = makeCronSupabase({
    flagValue: "on",
    mandates: [{
      id: "m1", team_id: "t1", season_number: 4, status: "proposed", focus: "balanced",
      goals: [{ type: "top_n_finish", target: 4, satisfaction_bonus: 10, satisfaction_penalty: 6 }],
      adjustments_allowed: 2, proposed_at: openedAt.toISOString(), auto_accept_deadline: null,
      source: { negotiation_power: { counteroffer_generosity: 1.0 } },
    }],
    teams: [{ id: "t1", user_id: "u1", name: "Team 1" }],
    users: [{ id: "u1", last_seen: null }], // ingen last_seen → korte tærskler (5 dage)
  });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(result.auto_accepted, 1);
  assert.equal(supabase._state.mandates[0].status, "active");
  assert.equal(supabase._state.mandates[0].adjustments_used, 0, "Keep på alt — ingen justeringer brugt");
  assert.equal(supabase._state.mandates[0].request_used, false, "ingen anmodning ved auto-accept");
  assert.equal(notified[0].metadata.titleCode, "notif.boardMandateAutoAccepted.title");
});

test("processMandateAutoAcceptCron: en AKTIV spiller (last_seen for nylig) auto-accepteres IKKE på dag 5", async () => {
  const openedAt = new Date("2026-09-03T00:00:00Z");
  const now = new Date(openedAt.getTime() + 5 * 24 * 60 * 60 * 1000 + 1000);
  const supabase = makeCronSupabase({
    flagValue: "on",
    mandates: [{ id: "m1", team_id: "t1", status: "proposed", proposed_at: openedAt.toISOString(), auto_accept_deadline: null }],
    teams: [{ id: "t1", user_id: "u1", name: "Team 1" }],
    users: [{ id: "u1", last_seen: now.toISOString() }], // aktiv lige nu → lange tærskler (10 dage)
  });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(result.auto_accepted, 0, "aktiv spiller beskyttes af det lange vindue (#3579-mønsteret)");
  assert.equal(supabase._state.mandates[0].status, "proposed", "urørt");
});

// ── #4839: cronen er en motor-skrivning — beta tæller som on ─────────────────

test("#4839 processMandateAutoAcceptCron: beta → bestyrelsen underskriver stadig (cron har ingen viewer)", async () => {
  const openedAt = new Date("2026-09-03T00:00:00Z");
  const now = new Date(openedAt.getTime() + 5 * 24 * 60 * 60 * 1000 + 1000);
  const supabase = makeCronSupabase({
    flagValue: "beta",
    mandates: [{
      id: "m1", team_id: "t1", season_number: 4, status: "proposed", focus: "balanced",
      goals: [{ type: "top_n_finish", target: 4, satisfaction_bonus: 10, satisfaction_penalty: 6 }],
      adjustments_allowed: 2, proposed_at: openedAt.toISOString(), auto_accept_deadline: null,
      source: { negotiation_power: { counteroffer_generosity: 1.0 } },
    }],
    teams: [{ id: "t1", user_id: "u1", name: "Team 1" }],
    users: [{ id: "u1", last_seen: null }],
  });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(result.auto_accepted, 1, "beta må ikke efterlade mandater hængende forbi deres deadline");
  assert.equal(supabase._state.mandates[0].status, "active");
});

test("#4839 processMandateAutoAcceptCron: off → stadig no-op, også som motor-skrivning", async () => {
  const supabase = makeCronSupabase({
    flagValue: "off",
    mandates: [{ id: "m1", team_id: "t1", status: "proposed", proposed_at: "2026-09-03T00:00:00Z", auto_accept_deadline: null }],
    teams: [{ id: "t1", user_id: "u1", name: "Team 1" }],
    users: [{ id: "u1", last_seen: null }],
  });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified) });
  assert.deepEqual(result, { mandates_checked: 0, reminders_sent: 0, auto_accepted: 0, lapsed_ended_season: 0, errors: 0, parked_teams_skipped: 0 });
  assert.equal(supabase._state.mandates[0].status, "proposed");
});

// ── #6122: højst én T-3 og én T-1 pr. mandat ─────────────────────────────────

function t3Fixture({ notifications = [] } = {}) {
  const openedAt = new Date("2026-09-27T10:00:00Z");
  return {
    // Korte vindue (last_seen null): T-3 fra dag 2, T-1 fra dag 4.
    now: new Date(openedAt.getTime() + 3 * 24 * 60 * 60 * 1000),
    supabase: makeCronSupabase({
      flagValue: "on",
      mandates: [{ id: "m1", team_id: "t1", season_number: 5, status: "proposed", proposed_at: openedAt.toISOString(), auto_accept_deadline: null }],
      teams: [{ id: "t1", user_id: "u1", name: "Team 1", team_dna_key: null }],
      users: [{ id: "u1", last_seen: null }],
      notifications,
    }),
  };
}

test("#6122 processMandateAutoAcceptCron: første T-3-tick sender påmindelsen", async () => {
  const { supabase, now } = t3Fixture();
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(result.reminders_sent, 1);
  assert.equal(notified[0].metadata.titleCode, "notif.boardMandateT3Reminder.title");
  assert.deepEqual(supabase._state.notificationQueries[0], {
    user_id: "u1",
    type: "board_update",
    related_id: "m1",
    "metadata->>titleCode": "notif.boardMandateT3Reminder.title",
  });
});

test("#6122 processMandateAutoAcceptCron: T-3 allerede sendt (anden daysLeft-tekst) → ingen ny påmindelse næste døgn", async () => {
  const { supabase, now } = t3Fixture({
    notifications: [{
      id: "n1", user_id: "u1", type: "board_update", related_id: "m1",
      metadata: { titleCode: "notif.boardMandateT3Reminder.title" },
    }],
  });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(notified.length, 0, "24t-tekst-dedup ville have sendt igen; mandat-nøglen gør ikke");
  assert.equal(result.reminders_sent, 0);
  assert.equal(result.errors, 0);
});

test("#6773 processMandateAutoAcceptCron: forslag for en AFSLUTTET sæson underskrives ikke, det udløber (lapsed)", async () => {
  const openedAt = new Date("2026-09-25T00:00:00Z");
  const now = new Date(openedAt.getTime() + 8 * 24 * 60 * 60 * 1000);
  const supabase = makeCronSupabase({
    flagValue: "on",
    seasons: [
      { id: "s3", number: 3, status: "completed" },
      { id: "s4", number: 4, status: "active" },
    ],
    mandates: [
      {
        id: "m-old", team_id: "t1", season_id: "s3", season_number: 3, status: "proposed", focus: "balanced",
        goals: [], adjustments_allowed: 2, proposed_at: openedAt.toISOString(), auto_accept_deadline: null,
        source: {},
      },
      {
        id: "m-new", team_id: "t1", season_id: "s4", season_number: 4, status: "proposed", focus: "balanced",
        goals: [{ type: "top_n_finish", target: 4, satisfaction_bonus: 10, satisfaction_penalty: 6 }],
        adjustments_allowed: 2, proposed_at: openedAt.toISOString(), auto_accept_deadline: null,
        source: { negotiation_power: { counteroffer_generosity: 1.0 } },
      },
    ],
    teams: [{ id: "t1", user_id: "u1", name: "Team 1" }],
    users: [{ id: "u1", last_seen: null }],
  });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  const byId = Object.fromEntries(supabase._state.mandates.map((m) => [m.id, m]));
  assert.equal(byId["m-old"].status, "lapsed", "den afsluttede sæsons forslag bliver aldrig aktivt");
  assert.equal(byId["m-old"].signed_at, undefined, "ingen underskrift");
  assert.equal(byId["m-new"].status, "active", "den aktuelle sæsons forslag auto-accepteres som før");
  assert.equal(result.lapsed_ended_season, 1);
  assert.equal(result.auto_accepted, 1);
  assert.equal(result.errors, 0);
  assert.ok(notified.every((n) => n.relatedId !== "m-old"), "ingen besked om det udløbne forslag");
});

test("#6780 (Codex P2) auto-accept: lapses forslaget under underskriften, sendes ingen 'underskrevet for dig'", async () => {
  const openedAt = new Date("2026-09-25T00:00:00Z");
  const now = new Date(openedAt.getTime() + 8 * 24 * 60 * 60 * 1000);
  const supabase = makeCronSupabase({
    flagValue: "on",
    seasons: [{ id: "s4", number: 4, status: "active" }],
    mandates: [{
      id: "m1", team_id: "t1", season_id: "s4", season_number: 4, status: "proposed", focus: "balanced",
      goals: [{ type: "top_n_finish", target: 4, satisfaction_bonus: 10, satisfaction_penalty: 6 }],
      adjustments_allowed: 2, proposed_at: openedAt.toISOString(), auto_accept_deadline: null,
      source: { negotiation_power: { counteroffer_generosity: 1.0 } },
    }],
    teams: [{ id: "t1", user_id: "u1", name: "Team 1" }],
    users: [{ id: "u1", last_seen: null }],
  });
  // Sæsonskiftet lapser forslaget lige før den betingede sign-opdatering.
  const origFrom = supabase.from.bind(supabase);
  supabase.from = (table) => {
    const api = origFrom(table);
    if (table !== "board_mandates") return api;
    return {
      ...api,
      update: (payload) => {
        if (payload.status === "active") supabase._state.mandates[0].status = "lapsed";
        return api.update(payload);
      },
    };
  };
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(supabase._state.mandates[0].status, "lapsed");
  assert.equal(result.auto_accepted, 0);
  assert.equal(result.errors, 0);
  assert.equal(notified.length, 0, "ingen besked om en underskrift der ikke skete");
});

// ── #6946: dedupe-sandheden er stemplet på mandatet, ikke indbakke-rækken ───

// notifyUser der faktisk "indsætter" i fake-indbakken, så en senere kørsel kan
// se (eller ikke se, efter sletning) rækken.
function makeInsertingNotifyUser(supabase, deliveredLog) {
  return async (args) => {
    deliveredLog.push(args);
    supabase._state.notifications.push({
      id: `n${supabase._state.notifications.length + 1}`,
      user_id: args.userId, type: args.type, related_id: args.relatedId, metadata: args.metadata,
    });
    return { delivered: true };
  };
}

test("#6946 første T-3-tick sender påmindelsen og stempler mandatet", async () => {
  const { supabase, now } = t3Fixture();
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeInsertingNotifyUser(supabase, notified), now });
  assert.equal(result.reminders_sent, 1);
  assert.equal(notified.length, 1);
  assert.equal(supabase._state.mandates[0].t3_notified_at, now.toISOString());
});

test("#6946 spilleren sletter T-3-beskeden → næste kørsler sender den IKKE igen", async () => {
  const { supabase, now } = t3Fixture();
  const notified = [];
  const notifyUser = makeInsertingNotifyUser(supabase, notified);
  await processMandateAutoAcceptCron({ supabase, notifyUser, now });
  assert.equal(notified.length, 1);

  supabase._state.notifications.length = 0; // hard DELETE i indbakken
  const later = new Date(now.getTime() + 30 * 60 * 1000);
  const nextDay = new Date(now.getTime() + 12 * 60 * 60 * 1000);
  const r1 = await processMandateAutoAcceptCron({ supabase, notifyUser, now: later });
  const r2 = await processMandateAutoAcceptCron({ supabase, notifyUser, now: nextDay });
  assert.equal(notified.length, 1, "ingen ny besked efter sletning");
  assert.equal(r1.reminders_sent + r2.reminders_sent, 0);
  assert.equal(r1.errors + r2.errors, 0);
});

test("#6946 idempotens: gentagne kørsler uden sletning giver præcis én T-3", async () => {
  const { supabase, now } = t3Fixture();
  const notified = [];
  const notifyUser = makeInsertingNotifyUser(supabase, notified);
  for (let i = 0; i < 4; i += 1) {
    await processMandateAutoAcceptCron({ supabase, notifyUser, now: new Date(now.getTime() + i * 30 * 60 * 1000) });
  }
  assert.equal(notified.length, 1);
  assert.equal(supabase._state.mandates[0].t3_notified_at, now.toISOString(), "første stempel bevares");
});

test("#6946 spilleren sletter T-1-beskeden → den sendes ikke igen", async () => {
  const openedAt = new Date("2026-09-27T10:00:00Z");
  const now = new Date(openedAt.getTime() + 4.2 * 24 * 60 * 60 * 1000); // korte vindue: T-1 fra dag 4
  const supabase = makeCronSupabase({
    flagValue: "on",
    mandates: [{ id: "m1", team_id: "t1", season_number: 5, status: "proposed", proposed_at: openedAt.toISOString(), auto_accept_deadline: null }],
    teams: [{ id: "t1", user_id: "u1", name: "Team 1", team_dna_key: null }],
    users: [{ id: "u1", last_seen: null }],
  });
  const notified = [];
  const notifyUser = makeInsertingNotifyUser(supabase, notified);
  await processMandateAutoAcceptCron({ supabase, notifyUser, now });
  assert.equal(notified[0].metadata.titleCode, "notif.boardMandateT1Reminder.title");
  assert.ok(supabase._state.mandates[0].t1_notified_at);

  supabase._state.notifications.length = 0;
  await processMandateAutoAcceptCron({ supabase, notifyUser, now: new Date(now.getTime() + 30 * 60 * 1000) });
  assert.equal(notified.length, 1);
});

test("#6946 spilleren sletter åbnings-notitsen → cronens fallback sender den ikke igen", async () => {
  const now = new Date("2026-09-03T12:00:00Z");
  const supabase = makeCronSupabase({
    flagValue: "on",
    mandates: [{ id: "m1", team_id: "t1", season_number: 4, status: "proposed", proposed_at: now.toISOString(), auto_accept_deadline: null }],
    teams: [{ id: "t1", user_id: "u1", name: "Team 1", team_dna_key: null }],
    users: [{ id: "u1", last_seen: null }],
  });
  const notified = [];
  const notifyUser = makeInsertingNotifyUser(supabase, notified);
  await processMandateAutoAcceptCron({ supabase, notifyUser, now });
  assert.equal(notified.length, 1);
  assert.ok(supabase._state.mandates[0].opened_notified_at);

  supabase._state.notifications.length = 0;
  await processMandateAutoAcceptCron({ supabase, notifyUser, now: new Date(now.getTime() + 30 * 60 * 1000) });
  assert.equal(notified.length, 1);
});

test("#6946 sæsonskiftets notits (uden stempel) stemples ved første cron-kørsel, så en senere sletning ikke genåbner", async () => {
  const proposedAt = new Date("2026-09-27T10:00:00Z");
  const now = new Date(proposedAt.getTime() + 30 * 60 * 1000);
  const supabase = makeCronSupabase({
    flagValue: "on",
    mandates: [{ id: "m1", team_id: "t1", season_number: 5, status: "proposed", proposed_at: proposedAt.toISOString(), auto_accept_deadline: null }],
    teams: [{ id: "t1", user_id: "u1", name: "Team 1", team_dna_key: null }],
    users: [{ id: "u1", last_seen: null }],
    notifications: [{ id: "n1", user_id: "u1", type: "board_update", related_id: "m1", metadata: { titleCode: "notif.boardMandateOpened.title" } }],
  });
  const notified = [];
  const notifyUser = makeInsertingNotifyUser(supabase, notified);
  await processMandateAutoAcceptCron({ supabase, notifyUser, now });
  assert.equal(notified.length, 0);
  assert.equal(supabase._state.mandates[0].opened_notified_at, now.toISOString(), "beviset er flyttet til mandatet");

  supabase._state.notifications.length = 0;
  await processMandateAutoAcceptCron({ supabase, notifyUser, now: new Date(now.getTime() + 30 * 60 * 1000) });
  assert.equal(notified.length, 0);
});

test("#6946 backfillet stempel uden notits-række → ingen besked og intet notits-opslag", async () => {
  const { supabase, now } = t3Fixture();
  supabase._state.mandates[0].t3_notified_at = "2026-09-29T10:00:00.000Z";
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeInsertingNotifyUser(supabase, notified), now });
  assert.equal(notified.length, 0);
  assert.equal(result.reminders_sent, 0);
  assert.equal(supabase._state.notificationQueries.length, 0);
  assert.equal(supabase._state.stampUpdates.length, 0);
});

test("#6946 fejler afsendelsen, sættes intet stempel, og næste kørsel prøver igen", async () => {
  const { supabase, now } = t3Fixture();
  const notified = [];
  const ok = makeInsertingNotifyUser(supabase, notified);
  const failing = async () => { throw new Error("insert failed"); };
  const r1 = await processMandateAutoAcceptCron({ supabase, notifyUser: failing, now });
  assert.equal(r1.errors, 1);
  assert.equal(supabase._state.mandates[0].t3_notified_at ?? null, null, "intet stempel uden levering");

  const later = new Date(now.getTime() + 30 * 60 * 1000);
  const r2 = await processMandateAutoAcceptCron({ supabase, notifyUser: ok, now: later });
  assert.equal(r2.reminders_sent, 1);
  assert.equal(notified.length, 1);
  assert.equal(supabase._state.mandates[0].t3_notified_at, later.toISOString());
});

test("#6946 (Codex P2) kørslen dør mellem afsendelse og stempel → næste kørsel stempler ud fra notitsen, ingen gensendelse og intet tab", async () => {
  const { supabase, now } = t3Fixture();
  const origFrom = supabase.from.bind(supabase);
  let failStampOnce = true;
  supabase.from = (table) => {
    const api = origFrom(table);
    if (table !== "board_mandates") return api;
    return {
      ...api,
      update: (payload) => {
        if ("t3_notified_at" in payload && failStampOnce) {
          failStampOnce = false;
          throw new Error("process died before stamp");
        }
        return api.update(payload);
      },
    };
  };
  const notified = [];
  const notifyUser = makeInsertingNotifyUser(supabase, notified);
  const r1 = await processMandateAutoAcceptCron({ supabase, notifyUser, now });
  assert.equal(notified.length, 1, "beskeden blev leveret");
  assert.equal(r1.errors, 1);
  assert.equal(supabase._state.mandates[0].t3_notified_at ?? null, null);

  const later = new Date(now.getTime() + 30 * 60 * 1000);
  const r2 = await processMandateAutoAcceptCron({ supabase, notifyUser, now: later });
  assert.equal(notified.length, 1, "ingen gensendelse");
  assert.equal(r2.errors, 0);
  assert.equal(supabase._state.mandates[0].t3_notified_at, later.toISOString(), "beviset flyttet til mandatet");
});

test("#6946 notifyUser leverer ikke (fx 24t-dedup) → intet stempel; notits-beviset tager over næste kørsel", async () => {
  const { supabase, now } = t3Fixture();
  const notified = [];
  const result = await processMandateAutoAcceptCron({
    supabase, notifyUser: async (args) => { notified.push(args); return { delivered: false, deduped: true }; }, now,
  });
  assert.equal(result.reminders_sent, 0);
  assert.equal(supabase._state.mandates[0].t3_notified_at ?? null, null);
});

test("#6946 migrations-vinduet: stempel-kolonnerne findes ikke endnu → gammel notits-dedupe, ingen fejl", async () => {
  const { supabase, now } = t3Fixture();
  const origFrom = supabase.from.bind(supabase);
  supabase.from = (table) => {
    const api = origFrom(table);
    if (table !== "board_mandates") return api;
    return {
      ...api,
      select: (columns) => {
        if (String(columns).includes("t3_notified_at")) {
          const failed = { eq: () => failed, then: (resolve) => resolve({ data: null, error: { code: "42703", message: "column board_mandates.t3_notified_at does not exist" } }) };
          return failed;
        }
        return api.select(columns);
      },
      update: (payload) => {
        if (Object.keys(payload).some((k) => k.endsWith("_notified_at"))) throw new Error("stempel skrevet uden kolonne");
        return api.update(payload);
      },
    };
  };
  const notified = [];
  const notifyUser = makeInsertingNotifyUser(supabase, notified);
  const r1 = await processMandateAutoAcceptCron({ supabase, notifyUser, now });
  const r2 = await processMandateAutoAcceptCron({ supabase, notifyUser, now: new Date(now.getTime() + 30 * 60 * 1000) });
  assert.equal(r1.errors + r2.errors, 0);
  assert.equal(notified.length, 1, "gammel dedupe: notits-rækken holder anden kørsel tilbage");
});

test("#6946 en anden fejl end manglende stempel-kolonne kastes stadig", async () => {
  const { supabase, now } = t3Fixture();
  const origFrom = supabase.from.bind(supabase);
  supabase.from = (table) => {
    const api = origFrom(table);
    if (table !== "board_mandates") return api;
    const failed = { eq: () => failed, then: (resolve) => resolve({ data: null, error: { code: "42703", message: "column board_mandates.status does not exist" } }) };
    return { ...api, select: () => failed };
  };
  await assert.rejects(() => processMandateAutoAcceptCron({ supabase, notifyUser: async () => ({ delivered: true }), now }));
});

// ── #8110 · Bestyrelsen er frosset for parkerede hold (#5902, A) ──────────────
// Prod siden 28/10: parkerede hold fik "Last chance", "The board signed your
// annual mandate for you" og "The board is waiting for your annual mandate".
// Samme filter som #8068/#8103: managerParking.isParkedTeam på teams.parked_at.

const PARKED_AT = "2026-10-25T03:00:00Z";

function parkedMandateFixture({ days, extraTeams = [], extraMandates = [], omitParkedAt = false }) {
  const openedAt = new Date("2026-10-28T10:00:00Z");
  return {
    now: new Date(openedAt.getTime() + days * 24 * 60 * 60 * 1000 + 1000),
    supabase: makeCronSupabase({
      flagValue: "on",
      mandates: [
        {
          id: "m-parked", team_id: "t-parked", season_number: 6, status: "proposed", focus: "balanced",
          goals: [{ type: "top_n_finish", target: 4, satisfaction_bonus: 10, satisfaction_penalty: 6 }],
          adjustments_allowed: 2, proposed_at: openedAt.toISOString(), auto_accept_deadline: null,
          source: { negotiation_power: { counteroffer_generosity: 1.0 } },
        },
        ...extraMandates.map((m) => ({ ...m, proposed_at: openedAt.toISOString() })),
      ],
      teams: [{ id: "t-parked", user_id: "u-parked", name: "Hold A", team_dna_key: null, parked_at: PARKED_AT }, ...extraTeams],
      users: [{ id: "u-parked", last_seen: null }, ...extraTeams.map((t) => ({ id: t.user_id, last_seen: null }))],
      omitParkedAt,
    }),
  };
}

test("#8110 parkeret hold, dag 2: ingen 'The board is waiting for your annual mandate'", async () => {
  const { supabase, now } = parkedMandateFixture({ days: 2 });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(notified.length, 0, "et parkeret hold får ingen T-3-påmindelse");
  assert.equal(result.reminders_sent, 0);
  assert.equal(result.parked_teams_skipped, 1);
  assert.equal(supabase._state.stampUpdates.length, 0, "intet stempel på et parkeret holds mandat");
});

test("#8110 parkeret hold, dag 4: ingen 'Last chance: sign your annual mandate'", async () => {
  const { supabase, now } = parkedMandateFixture({ days: 4 });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(notified.length, 0, "et parkeret hold får ingen kritisk T-1-påmindelse");
  assert.equal(result.reminders_sent, 0);
  assert.equal(result.parked_teams_skipped, 1);
});

test("#8110 parkeret hold, dag 5: bestyrelsen underskriver IKKE, og der sendes ingen besked", async () => {
  const { supabase, now } = parkedMandateFixture({ days: 5 });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(result.auto_accepted, 0);
  assert.equal(notified.length, 0, "ingen 'The board signed your annual mandate for you'");
  assert.equal(supabase._state.mandates[0].status, "proposed", "forslaget står urørt, til holdet vender tilbage");
  assert.equal(supabase._state.events.length, 0, "ingen bestyrelses-hændelse fra en underskrift");
});

test("#8110 et aktivt hold i samme kørsel får sin påmindelse som før", async () => {
  const { supabase, now } = parkedMandateFixture({
    days: 4,
    extraTeams: [{ id: "t-active", user_id: "u-active", name: "Hold B", team_dna_key: null, parked_at: null }],
    extraMandates: [{ id: "m-active", team_id: "t-active", season_number: 6, status: "proposed", auto_accept_deadline: null }],
  });
  const notified = [];
  const result = await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.deepEqual(notified.map((n) => n.userId), ["u-active"]);
  assert.equal(notified[0].metadata.titleCode, "notif.boardMandateT1Reminder.title");
  assert.equal(result.reminders_sent, 1);
  assert.equal(result.parked_teams_skipped, 1);
});

test("#8110 kan parkeringen ikke aflæses (parked_at mangler i opslaget), fejler kørslen og sender intet", async () => {
  const { supabase, now } = parkedMandateFixture({
    days: 5,
    omitParkedAt: true,
    extraTeams: [{ id: "t-active", user_id: "u-active", name: "Hold B", team_dna_key: null }],
    extraMandates: [{ id: "m-active", team_id: "t-active", season_number: 6, status: "proposed", auto_accept_deadline: null }],
  });
  const notified = [];
  await assert.rejects(
    processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now }),
    /parked_at/
  );
  assert.equal(notified.length, 0, "ingen besked, når parkeringen ikke kan aflæses");
  assert.ok(supabase._state.mandates.every((m) => m.status === "proposed"), "intet underskrevet");
});

// =============================================================================
// #9954 · Mødet åbner først, når sæsonen er åben
// =============================================================================

const meetingWorld = ({ seasonStatus = "active", lastSeen = null, mandate = {}, userId = /** @type {string|null} */ ("u1"), notifications = [] } = {}) => makeCronSupabase({
  mandates: [{ id: "m1", team_id: "t1", season_id: "s8", season_number: 8, status: "proposed", proposed_at: null, auto_accept_deadline: "2027-01-28T18:20:00.000Z", ...mandate }],
  teams: [{ id: "t1", user_id: userId, name: "Team 1", team_dna_key: null }],
  users: [{ id: "u1", last_seen: lastSeen }],
  boardMembers: [{ archetype_key: "sponsoraten", is_chairman: true }],
  seasons: [{ id: "s7", number: 7, status: "completed" }, { id: "s8", number: 8, status: seasonStatus }],
  notifications,
});

test("#9954 sæsonen er ikke åbnet: ingen besked, ingen frist og ingen underskrift, uanset hvor længe det varer", async () => {
  for (const mandate of [{}, { proposed_at: "2027-01-23T18:20:00.000Z" }]) {
    const supabase = meetingWorld({ seasonStatus: "upcoming", mandate });
    const notified = [];
    for (const at of ["2027-01-23T18:40:00Z", "2027-02-20T18:40:00Z"]) {
      await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now: new Date(at) });
    }
    assert.equal(notified.length, 0);
    assert.equal(supabase._state.mandates[0].status, "proposed");
    assert.equal(supabase._state.mandates[0].proposed_at, mandate.proposed_at ?? null);
  }
});

test("#9954 sæsonen er åbnet: fristen regnes fra åbningen, og beskeden siger det samme antal dage", async () => {
  const now = new Date("2027-01-23T18:50:00Z");
  for (const [lastSeen, days] of [[null, 5], ["2027-01-23T10:00:00Z", 10]]) {
    const supabase = meetingWorld({ lastSeen });
    const notified = [];
    const summary = await openAnnualMeetings({ supabase, seasonId: "s8", notifyUser: makeNotifyUser(notified), now });
    const [mandate] = supabase._state.mandates;
    assert.equal(summary.reminders_sent, 1);
    assert.equal(mandate.proposed_at, now.toISOString());
    assert.equal(mandate.auto_accept_deadline, new Date(now.getTime() + days * 86_400_000).toISOString());
    assert.equal(mandate.opened_notified_at, now.toISOString());
    assert.equal(notified[0].metadata.messageParams.days, days);
  }
});

test("#9954 genforsøg af skiftet og reservejobbet sender ikke igen og flytter ikke fristen", async () => {
  const supabase = meetingWorld();
  const notified = [];
  const notifyUser = makeNotifyUser(notified);
  await openAnnualMeetings({ supabase, seasonId: "s8", notifyUser, now: new Date("2027-01-23T18:50:00Z") });
  const deadline = supabase._state.mandates[0].auto_accept_deadline;
  await openAnnualMeetings({ supabase, seasonId: "s8", notifyUser, now: new Date("2027-01-23T18:55:00Z") });
  await processMandateAutoAcceptCron({ supabase, notifyUser, now: new Date("2027-01-23T19:20:00Z") });
  assert.equal(notified.length, 1);
  assert.equal(supabase._state.mandates[0].auto_accept_deadline, deadline);
});

test("#9954 skiftet nåede ikke at åbne mødet: reservejobbet gør det med fuld frist", async () => {
  const supabase = meetingWorld();
  const notified = [];
  const now = new Date("2027-01-24T07:00:00Z");
  await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now });
  assert.equal(notified.length, 1);
  assert.equal(supabase._state.mandates[0].proposed_at, now.toISOString());
});

test("#9954 beskeden fejlede ved åbningen: reservejobbet sender den", async () => {
  const supabase = meetingWorld();
  const notified = [];
  const summary = await openAnnualMeetings({
    supabase, seasonId: "s8", now: new Date("2027-01-23T18:50:00Z"),
    notifyUser: async () => { throw new Error("notifications insert failed"); },
  });
  assert.equal(summary.errors, 1);
  await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now: new Date("2027-01-23T19:20:00Z") });
  assert.equal(notified.length, 1);
});

test("#5752 openAnnualMeetings: hold uden manager (AI) → mødet åbner, men ingen notits", async () => {
  const supabase = meetingWorld({ userId: null });
  const notified = [];
  const now = new Date("2027-01-23T18:50:00Z");
  const summary = await openAnnualMeetings({ supabase, seasonId: "s8", notifyUser: makeNotifyUser(notified), now });
  assert.equal(notified.length, 0);
  assert.equal(summary.reminders_sent, 0);
  assert.equal(summary.errors, 0);
  assert.equal(supabase._state.mandates[0].proposed_at, now.toISOString());
});

test("#9954 openAnnualMeetings rører kun den sæson, der er åbnet", async () => {
  const supabase = meetingWorld();
  const notified = [];
  await openAnnualMeetings({ supabase, seasonId: "andet", notifyUser: makeNotifyUser(notified), now: new Date() });
  assert.equal(notified.length, 0);
  assert.equal(supabase._state.mandates[0].proposed_at, null);
});

test("#9954 lovet 10 dage: bestyrelsen skriver ikke under før fristen, selv om spilleren bliver væk", async () => {
  const supabase = meetingWorld({ lastSeen: "2027-01-13T12:00:00Z" });
  const notified = [];
  const notifyUser = makeNotifyUser(notified);
  const opened = new Date("2027-01-23T18:50:00Z").getTime();
  const at = (days) => new Date(opened + days * 86_400_000);
  await openAnnualMeetings({ supabase, seasonId: "s8", notifyUser, now: at(0) });
  assert.equal(notified[0].metadata.messageParams.days, 10);
  for (const day of [4, 5, 7, 8, 9.9]) await processMandateAutoAcceptCron({ supabase, notifyUser, now: at(day) });
  assert.equal(supabase._state.mandates[0].status, "proposed");
  assert.deepEqual(notified.slice(1).map((n) => n.metadata.messageParams.daysLeft), [5, 2]);
  await processMandateAutoAcceptCron({ supabase, notifyUser, now: at(10) });
  assert.equal(supabase._state.mandates[0].status, "active");
});

// Forslag midt i en åben sæson (nyt eller optøet hold) skrives med den korte frist.
test("#9954 forslag midt i sæsonen: den frist, beskeden lover, er også den gemte, og den holder", async () => {
  const opened = new Date("2027-02-03T12:00:00Z").getTime();
  const at = (days) => new Date(opened + days * 86_400_000);
  const deadline = (supabase) => supabase._state.mandates[0].auto_accept_deadline;
  for (const [lastSeenDaysBefore, promised] of [[13, 10], [null, 5]]) {
    const supabase = meetingWorld({
      mandate: { proposed_at: at(0).toISOString(), auto_accept_deadline: at(5).toISOString() },
      lastSeen: lastSeenDaysBefore == null ? null : at(-lastSeenDaysBefore).toISOString(),
    });
    const notified = [];
    const run = (days) => processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now: at(days) });
    await run(0.02);
    assert.equal(notified[0].metadata.messageParams.days, promised);
    assert.equal(deadline(supabase), at(promised).toISOString());
    // Spilleren kommer ikke tilbage. Efter dag 1 tæller han ikke længere som aktiv.
    for (const day of [4, promised - 0.1]) await run(day);
    assert.equal(supabase._state.mandates[0].status, "proposed", `underskrevet før dag ${promised}`);
    await run(promised);
    assert.equal(supabase._state.mandates[0].status, "active");
  }
});

test("#9954 spilleren kommer tilbage efter en kort frist: den lange gemmes, og påmindelsen passer med siden", async () => {
  const opened = new Date("2027-02-03T12:00:00Z").getTime();
  const at = (days) => new Date(opened + days * 86_400_000);
  const supabase = meetingWorld({ mandate: { proposed_at: at(0).toISOString(), auto_accept_deadline: at(5).toISOString(), opened_notified_at: at(0).toISOString() }, lastSeen: at(4).toISOString() });
  const notified = [];
  await processMandateAutoAcceptCron({ supabase, notifyUser: makeNotifyUser(notified), now: at(5) });
  assert.equal(supabase._state.mandates[0].status, "proposed");
  assert.equal(supabase._state.mandates[0].auto_accept_deadline, at(10).toISOString());
  assert.equal(notified[0].metadata.messageParams.daysLeft, 5);
});
