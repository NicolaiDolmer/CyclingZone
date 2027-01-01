import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createClient } from "@supabase/supabase-js";
import { createTeamNameCheckRouter } from "./teamNameCheck.ts";

const TEAMS = ["Polder Cycling", "100% Racing", "Team_Nord"];

/** Den rigtige klient mod en lille stand-in, der læser mønstret, som databasen gør. */
function supabase({ broken = false } = {}) {
  const asked: URL[] = [];
  const client = createClient("http://db.test", "key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) => {
        const url = new URL(String(input));
        asked.push(url);
        if (broken) return Response.json({ message: "boom" }, { status: 400 });
        const pattern = url.searchParams.get("name")!.replace(/^ilike\./, "");
        const source = pattern.replace(/\\(.)|([%*])|(_)|([^\\%*_])/g, (_all, escaped, many, one, plain) =>
          many ? ".*" : one ? "." : (escaped ?? plain).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        return Response.json(TEAMS.filter((name) => new RegExp(`^${source}$`, "i").test(name)).map((name) => ({ name })));
      },
    },
  });
  return { client, asked };
}

async function serve(options: Parameters<typeof createTeamNameCheckRouter>[0], run: (ask: (name?: string) => Promise<Response>) => Promise<void>) {
  const app = express();
  app.use("/api/public/team-name", createTeamNameCheckRouter(options));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/public/team-name`;
    await run((name) => fetch(name === undefined ? base : `${base}?${new URLSearchParams({ name })}`));
  } finally {
    await new Promise((done) => server.close(done));
  }
}

test("answers only taken or free, whatever the case and the spaces around it", async () => {
  const { client } = supabase();
  await serve({ supabase: client }, async (ask) => {
    for (const [name, taken] of [["Polder Cycling", true], ["  polder CYCLING ", true], ["Polder", false], ["100% racing", true]] as const) {
      const res = await ask(name);
      assert.equal(res.status, 200, name);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.deepEqual(await res.json(), { taken }, name);
    }
  });
});

test("wildcards are ordinary characters, so names cannot be searched for", async () => {
  const { client } = supabase();
  await serve({ supabase: client }, async (ask) => {
    for (const name of ["%%%", "***", "Pol%", "Pol*", "Polder_Cycling", "TeamXNord"]) assert.deepEqual(await (await ask(name)).json(), { taken: false }, name);
    assert.deepEqual(await (await ask("team_nord")).json(), { taken: true });
  });
});

test("a missing, short or very long name is refused without asking the database", async () => {
  const { client, asked } = supabase();
  await serve({ supabase: client }, async (ask) => {
    for (const name of [undefined, "", " a ", "x".repeat(101)]) assert.equal((await ask(name)).status, 400);
  });
  assert.equal(asked.length, 0);
});

test("a failed lookup is an error, never an answer", async (t) => {
  t.mock.method(console, "error", () => {});
  const { client } = supabase({ broken: true });
  await serve({ supabase: client }, async (ask) => {
    const res = await ask("Polder Cycling");
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { error: "team_name_check_failed" });
  });
});

test("the same address cannot keep asking", async () => {
  const before = process.env.RATE_LIMIT_DISABLED;
  delete process.env.RATE_LIMIT_DISABLED;
  const { client, asked } = supabase();
  try {
    await serve({ supabase: client, limit: 3 }, async (ask) => {
      for (let i = 0; i < 3; i += 1) assert.equal((await ask(`Hold ${i}`)).status, 200);
      assert.equal((await ask("Hold 4")).status, 429);
    });
  } finally {
    if (before !== undefined) process.env.RATE_LIMIT_DISABLED = before;
  }
  assert.equal(asked.length, 3);
});
