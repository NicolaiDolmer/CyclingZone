// #6494 trin 1 · Kontoskift: hver konto-bundne modul-cache er meldt ind i registret og tømmes,
// når kontoen skifter (UserProfileProvider melder bruger-id'et ind med viewerCaches.observe).
// Én prøve pr. cache: fyld den, skift konto, og se at næste opslag henter forfra for den nye konto.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw/http";
import { API, DB, server } from "./support/server.ts";
import { viewerCaches } from "../../src/lib/viewerCacheRegistry.ts";
import { sharedRequestCache } from "../../src/lib/sharedRequestCache.js";
import useMentionableManagers from "../../src/hooks/useMentionableManagers.js";
import { ensureIdentity, logEvent, logSessionStart } from "../../src/lib/logEvent.js";
import { loadFatigueNow, loadRiderCard } from "../../src/components/ui/RiderHoverCard.tsx";
import { loadSeasonFit } from "../../src/components/calendar/RacePeekCard.tsx";
import { useMyTeamId } from "../../src/hooks/useMyTeamId.js";
import { __resetPosthogCaptureForTests, registerPosthogCapture } from "../../src/lib/posthogCapture.ts";

vi.mock("../../src/lib/supabase.ts", async (original) =>
  (await import("./support/session.ts")).signedIn(await original()));

/** Fast ur til sessionsvinduet (AGENTS 16): prøverne læser aldrig vægur-tiden. */
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);

let currentUser = "user-a";
vi.mock("../../src/lib/getAuthedUser.js", () => ({
  getAuthedUser: async () => ({ id: currentUser }),
}));

/** Det UserProfileProvider gør ved en auth-hændelse: melder bruger-id'et ind. */
function switchAccount(next: string) {
  currentUser = next;
  viewerCaches.observe(next);
}

beforeAll(() => { viewerCaches.observe("user-a"); });
afterEach(() => { switchAccount("user-a"); viewerCaches.clearAll(); });

describe("kontoskift tømmer modul-caches", () => {
  it("sharedRequestCache: den forrige kontos TTL-kopi bruges ikke af den næste", async () => {
    const first = await sharedRequestCache.get("GET /api/scouting/me", async () => ({ owner: "user-a" }));
    expect(first).toEqual({ owner: "user-a" });
    const cached = await sharedRequestCache.get("GET /api/scouting/me", async () => ({ owner: "never" }));
    expect(cached).toEqual({ owner: "user-a" });
    switchAccount("user-b");
    const next = await sharedRequestCache.get("GET /api/scouting/me", async () => ({ owner: "user-b" }));
    expect(next).toEqual({ owner: "user-b" });
  });

  it("@-nævnbare managere: hentes forfra efter skiftet", async () => {
    let calls = 0;
    server.use(http.get(`${API}/api/forum/mentionable-managers`, () => {
      calls += 1;
      return HttpResponse.json({ managers: [{ name: `m${calls}` }] });
    }));
    const one = renderHook(() => useMentionableManagers());
    await waitFor(() => expect(one.result.current).toEqual([{ name: "m1" }]));
    one.unmount();
    const cached = renderHook(() => useMentionableManagers());
    expect(cached.result.current).toEqual([{ name: "m1" }]);
    cached.unmount();
    expect(calls).toBe(1);
    switchAccount("user-b");
    const fresh = renderHook(() => useMentionableManagers());
    await waitFor(() => expect(fresh.result.current).toEqual([{ name: "m2" }]));
    expect(calls).toBe(2);
  });

  it("logEvent: events efter skiftet får den nye kontos id og hold", async () => {
    server.use(http.get(`${DB}/rest/v1/teams`, ({ request }) => {
      const userId = new URL(request.url).searchParams.get("user_id")?.replace("eq.", "");
      return HttpResponse.json({ id: `team-of-${userId}` });
    }));
    expect(await ensureIdentity()).toEqual({ userId: "user-a", teamId: "team-of-user-a" });
    switchAccount("user-b");
    expect(await ensureIdentity()).toEqual({ userId: "user-b", teamId: "team-of-user-b" });
  });

  it("logEvent: B's session_started bruger aldrig A's cachede identitet, før registret har set skiftet", async () => {
    // #9537-kontrol 2: ved et direkte kontoskift kan App's SIGNED_IN-lytter køre før
    // UserProfileProviders observe. Auth-hændelsens konto skal vinde over cachen.
    server.use(http.get(`${DB}/rest/v1/teams`, ({ request }) => {
      const userId = new URL(request.url).searchParams.get("user_id")?.replace("eq.", "");
      return HttpResponse.json({ id: `team-of-${userId}` });
    }));
    expect(await ensureIdentity()).toEqual({ userId: "user-a", teamId: "team-of-user-a" });
    currentUser = "user-b"; // ingen observe endnu
    expect(await ensureIdentity("user-b")).toEqual({ userId: "user-b", teamId: "team-of-user-b" });
    expect(await ensureIdentity()).toEqual({ userId: "user-b", teamId: "team-of-user-b" });
  });

  it("logEvent: et opslag med forventet A, der lander på B, udleveres ikke", async () => {
    server.use(http.get(`${DB}/rest/v1/teams`, () => HttpResponse.json({ id: "team-b" })));
    currentUser = "user-b";
    expect(await ensureIdentity("user-a")).toBeNull();
  });

  describe("afsendelse (samtykke givet)", () => {
    const sent: Array<{ user_id: string; event_name: string; event_data: Record<string, unknown> }> = [];
    beforeEach(() => {
      sent.length = 0;
      localStorage.setItem("cz_consent_v1", JSON.stringify({ analytics: true }));
      server.use(
        http.get(`${DB}/rest/v1/teams`, ({ request }) => {
          const userId = new URL(request.url).searchParams.get("user_id")?.replace("eq.", "");
          return HttpResponse.json({ id: `team-of-${userId}` });
        }),
        http.post(`${DB}/rest/v1/player_events`, async ({ request }) => {
          const body = await request.json() as typeof sent[number] | Array<typeof sent[number]>;
          sent.push(...(Array.isArray(body) ? body : [body]));
          return new HttpResponse(null, { status: 201 });
        }),
      );
    });
    afterEach(() => { localStorage.removeItem("cz_consent_v1"); });

    it("et cachehit for A sendes ikke, når kontoen skifter til B inden afsendelsen", async () => {
      expect(await ensureIdentity()).toEqual({ userId: "user-a", teamId: "team-of-user-a" });
      logEvent("cache_hit_probe");
      switchAccount("user-b"); // samme tick: før afsenderen er kommet videre efter opslaget
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sent.filter((e) => e.user_id === "user-a")).toEqual([]);
    });

    it("session_started dedupliker på (konto, session): B's start undertrykkes ikke af A's", async () => {
      logSessionStart("user-a", NOW);
      await waitFor(() => expect(sent.map((e) => e.user_id)).toEqual(["user-a"]));
      logSessionStart("user-a", NOW); // samme konto og session: ingen ny
      switchAccount("user-b");
      logSessionStart("user-b", NOW);
      await waitFor(() => expect(sent.map((e) => `${e.event_name}:${e.user_id}`))
        .toEqual(["session_started:user-a", "session_started:user-b"]));
    });

    // #9537-kontrol 4. Egne konto-id'er, fordi dedupen husker sendte starter for hele modulet.
    it("session_started: A → B → A sender A's start én gang i samme session", async () => {
      switchAccount("user-e");
      logSessionStart("user-e", NOW);
      await waitFor(() => expect(sent.map((e) => e.user_id)).toEqual(["user-e"]));
      switchAccount("user-f");
      logSessionStart("user-f", NOW);
      await waitFor(() => expect(sent.map((e) => e.user_id)).toEqual(["user-e", "user-f"]));
      switchAccount("user-e");
      logSessionStart("user-e", NOW);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sent.map((e) => e.user_id)).toEqual(["user-e", "user-f"]);
    });

    it("session_started: et forsøg, som konto-tjekket afviser, spærrer ikke for det næste", async () => {
      switchAccount("user-d"); // auth-hændelsen siger user-c, men den aktuelle konto er user-d
      logSessionStart("user-c", NOW);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sent).toEqual([]);
      switchAccount("user-c");
      logSessionStart("user-c", NOW);
      await waitFor(() => expect(sent.map((e) => `${e.event_name}:${e.user_id}`))
        .toEqual(["session_started:user-c"]));
    });

    it("session_started: A → B → A, mens A's første opslag kører, sender den nye A-generation selv", async () => {
      // Kontrol 5: det første forsøg afvises efter skiftet; det må ikke blokere det nye.
      let release: () => void = () => {};
      let teamCalls = 0;
      server.use(http.get(`${DB}/rest/v1/teams`, async ({ request }) => {
        teamCalls += 1;
        const userId = new URL(request.url).searchParams.get("user_id")?.replace("eq.", "");
        if (teamCalls === 1) await new Promise<void>((resolve) => { release = resolve; });
        return HttpResponse.json({ id: `team-of-${userId}` });
      }));
      switchAccount("user-h");
      logSessionStart("user-h", NOW);
      await waitFor(() => expect(teamCalls).toBe(1));
      switchAccount("user-i");
      switchAccount("user-h");
      logSessionStart("user-h", NOW);
      await waitFor(() => expect(sent.map((e) => e.user_id)).toEqual(["user-h"]));
      release();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sent.map((e) => e.user_id)).toEqual(["user-h"]);
    });

    it("session_started: lukker PostHog under opslaget, markeres starten ikke som sendt", async () => {
      // Kontrol 5: kun PostHog er åben (intet databasesamtykke), og den lukker, mens
      // identiteten slås op. Eventet er ikke afleveret, så næste forsøg skal sende.
      localStorage.removeItem("cz_consent_v1");
      let capturing = true;
      const captured: string[] = [];
      registerPosthogCapture({
        isCapturing: () => capturing,
        capture: (name, _properties, options) => { captured.push(`${name}:${options?.userId}`); },
      });
      let release: () => void = () => {};
      let teamCalls = 0;
      server.use(http.get(`${DB}/rest/v1/teams`, async () => {
        teamCalls += 1;
        if (teamCalls === 1) await new Promise<void>((resolve) => { release = resolve; });
        return HttpResponse.json({ id: "team-of-user-j" });
      }));
      try {
        switchAccount("user-j");
        logSessionStart("user-j", NOW);
        await waitFor(() => expect(teamCalls).toBe(1));
        capturing = false;
        release();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(captured).toEqual([]);
        capturing = true;
        logSessionStart("user-j", NOW);
        await waitFor(() => expect(captured).toEqual(["session_started:user-j"]));
      } finally {
        __resetPosthogCaptureForTests();
      }
    });

    it("session_started: to kald, mens det første er undervejs, sender kun én", async () => {
      switchAccount("user-g");
      logSessionStart("user-g", NOW);
      logSessionStart("user-g", NOW);
      await waitFor(() => expect(sent.map((e) => e.user_id)).toEqual(["user-g"]));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sent.map((e) => e.user_id)).toEqual(["user-g"]);
    });

    it("session_started: uret styrer sessionsvinduet, så en ny session efter 30 min sender igen", async () => {
      // Codex-P1 (#9537): sessionen afgøres af det injicerede ur, ikke af vægur-tiden.
      switchAccount("user-k");
      logSessionStart("user-k", NOW);
      await waitFor(() => expect(sent.map((e) => e.user_id)).toEqual(["user-k"]));
      logSessionStart("user-k", NOW + 29 * 60 * 1000); // samme vindue: ingen ny
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sent).toHaveLength(1);
      logSessionStart("user-k", NOW + 29 * 60 * 1000 + 31 * 60 * 1000); // vinduet er udløbet: ny session
      await waitFor(() => expect(sent.map((e) => e.user_id)).toEqual(["user-k", "user-k"]));
      expect(sent[0].event_data.sid).not.toBe(sent[1].event_data.sid);
    });
  });

  it("logEvent: et opslag der lander efter skiftet huskes ikke", async () => {
    server.use(http.get(`${DB}/rest/v1/teams`, () => HttpResponse.json({ id: "team-a" })));
    const pending = ensureIdentity();
    switchAccount("user-b");
    // Et svar fra foer skiftet udleveres ikke: eventet maa ikke sendes under konto A.
    expect(await pending).toBeNull();
    server.use(http.get(`${DB}/rest/v1/teams`, () => HttpResponse.json({ id: "team-b" })));
    expect(await ensureIdentity()).toEqual({ userId: "user-b", teamId: "team-b" });
  });

  it("rytterkortet og egne rytteres træthed: glemmes ved skiftet", () => {
    // Kortets opslag må gerne fejle her; prøven ser kun på, om cachen genbruger løftet.
    server.use(
      http.all(`${DB}/*`, () => HttpResponse.json([])),
      http.all(`${API}/*`, () => HttpResponse.json({})),
    );
    const card = loadRiderCard("rider-1", "team-a");
    card.catch(() => {});
    expect(loadRiderCard("rider-1", "team-a")).toBe(card);
    const fatigue = loadFatigueNow("rider-1");
    expect(loadFatigueNow("rider-1")).toBe(fatigue);
    switchAccount("user-b");
    const nextCard = loadRiderCard("rider-1", "team-a");
    nextCard.catch(() => {});
    expect(nextCard).not.toBe(card);
    expect(loadFatigueNow("rider-1")).not.toBe(fatigue);
  });

  it("@-nævnbare managere: et svar der lander efter skiftet når aldrig en komponent", async () => {
    let release: () => void = () => {};
    let calls = 0;
    server.use(http.get(`${API}/api/forum/mentionable-managers`, async () => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => { release = resolve; });
        return HttpResponse.json({ managers: [{ name: "of-a" }] });
      }
      return HttpResponse.json({ managers: [{ name: "of-b" }] });
    }));
    const mounted = renderHook(() => useMentionableManagers());
    await waitFor(() => expect(calls).toBe(1));
    switchAccount("user-b");
    release();
    await waitFor(() => expect(mounted.result.current).toEqual([{ name: "of-b" }]));
    expect(calls).toBe(2);
    mounted.unmount();
  });

  it("logEvent: parallelle kald deler ét holdopslag", async () => {
    let teamCalls = 0;
    server.use(http.get(`${DB}/rest/v1/teams`, () => {
      teamCalls += 1;
      return HttpResponse.json({ id: "team-a" });
    }));
    const [one, two, three] = await Promise.all([ensureIdentity(), ensureIdentity(), ensureIdentity()]);
    expect(one).toEqual({ userId: "user-a", teamId: "team-a" });
    expect(two).toEqual(one);
    expect(three).toEqual(one);
    expect(teamCalls).toBe(1);
  });

  it("mit hold (useMyTeamId): slås op forfra efter skiftet", async () => {
    let teamCalls = 0;
    server.use(http.get(`${DB}/rest/v1/teams`, () => {
      teamCalls += 1;
      return HttpResponse.json({ id: `team-${teamCalls}` });
    }));
    const hook = renderHook(() => useMyTeamId());
    await waitFor(() => expect(hook.result.current).toEqual({ teamId: "team-1", resolved: true }));
    switchAccount("user-b");
    await waitFor(() => expect(hook.result.current).toEqual({ teamId: "team-2", resolved: true }));
    expect(teamCalls).toBe(2);
    hook.unmount();
  });

  it("løbskortets sæsonmatch (RacePeekCard): hentes forfra efter skiftet", async () => {
    let calls = 0;
    server.use(http.get(`${API}/api/races/selection/season`, () => {
      calls += 1;
      return HttpResponse.json({ enabled: true, races: [], riders: [{ id: `r${calls}` }] });
    }));
    const first = await loadSeasonFit(7);
    expect(await loadSeasonFit(7)).toBe(first);
    expect(calls).toBe(1);
    switchAccount("user-b");
    const next = await loadSeasonFit(7);
    expect(next).not.toBe(first);
    expect(calls).toBe(2);
  });

  it("samme konto igen (faneskift, token-refresh) tømmer intet", async () => {
    const first = await sharedRequestCache.get("GET /api/x", async () => ({ n: 1 }));
    switchAccount("user-a");
    expect(await sharedRequestCache.get("GET /api/x", async () => ({ n: 2 }))).toBe(first);
  });

  // #9537-kontrol: et sent FEJLsvar fra konto A må ikke slette konto B's nye cachepost
  // (og dermed udløse et ekstra kald). Hver cache sletter kun sin egen post.
  it("løbskortets sæsonmatch: et sent fejlsvar fra A sletter ikke B's post", async () => {
    let release: () => void = () => {};
    let calls = 0;
    server.use(http.get(`${API}/api/races/selection/season`, async () => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => { release = resolve; });
        return HttpResponse.json({ enabled: false });
      }
      return HttpResponse.json({ enabled: true, races: [], riders: [] });
    }));
    const fromA = loadSeasonFit(8);
    await waitFor(() => expect(calls).toBe(1));
    switchAccount("user-b");
    const fromB = loadSeasonFit(8);
    expect(await fromB).not.toBeNull();
    release();
    expect(await fromA).toBeNull();
    expect(loadSeasonFit(8)).toBe(fromB);
    expect(calls).toBe(2);
  });

  it("rytterkortet: et sent fejlsvar fra A sletter ikke B's kort", async () => {
    let release: () => void = () => {};
    let riderCalls = 0;
    server.use(
      http.get(`${DB}/rest/v1/riders`, async () => {
        riderCalls += 1;
        if (riderCalls === 1) {
          await new Promise<void>((resolve) => { release = resolve; });
          return HttpResponse.json({ message: "boom" }, { status: 500 });
        }
        return HttpResponse.json({ id: "rider-9", team_id: null });
      }),
      http.all(`${DB}/*`, () => HttpResponse.json([])),
    );
    const fromA = loadRiderCard("rider-9", "team-x");
    fromA.catch(() => {});
    await waitFor(() => expect(riderCalls).toBe(1));
    switchAccount("user-b");
    const fromB = loadRiderCard("rider-9", "team-x");
    fromB.catch(() => {});
    release();
    await expect(fromA).rejects.toBeTruthy();
    expect(loadRiderCard("rider-9", "team-x")).toBe(fromB);
  });

  it("egne rytteres træthed: et sent tomt svar fra A sletter ikke B's post", async () => {
    let release: () => void = () => {};
    let calls = 0;
    server.use(http.get(`${API}/api/riders/:id/fatigue-now`, async () => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => { release = resolve; });
        return HttpResponse.json({ enabled: true, own: false });
      }
      return HttpResponse.json({ enabled: true, own: true, fatigue: 12 });
    }));
    const fromA = loadFatigueNow("rider-7");
    await waitFor(() => expect(calls).toBe(1));
    switchAccount("user-b");
    const fromB = loadFatigueNow("rider-7");
    await waitFor(() => expect(calls).toBe(2));
    release();
    expect(await fromA).toEqual({ fatigue: null });
    expect(await fromB).toEqual({ fatigue: 12 });
    expect(loadFatigueNow("rider-7")).toBe(fromB);
    expect(calls).toBe(2);
  });
});
