import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { PGlite } from "@electric-sql/pglite";
import { createClient } from "@supabase/supabase-js";
import { createTeamNameCheckRouter, wholeName } from "./teamNameCheck.ts";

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
        const pattern = new RegExp(url.searchParams.get("name")!.replace(/^imatch\./, ""), "i");
        return Response.json(TEAMS.filter((name) => pattern.test(name)).slice(0, Number(url.searchParams.get("limit"))).map((_name, id) => ({ id })));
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
    for (const name of ["%%%", "***", "...", ".*.*", "Polder Cycling|x", "Pol%", "Pol*", "Polder_Cycling", "TeamXNord"]) assert.deepEqual(await (await ask(name)).json(), { taken: false }, name);
    assert.deepEqual(await (await ask("team_nord")).json(), { taken: true });
  });
});

test("the database reads every character in the name as itself", async () => {
  const db = new PGlite();
  const names = ["Polder Cycling", "***", "a.b", "100% Racing", "Team_Nord", "C:\\Team", "(A|B) [x]{2}^$?+", "Ærø Ådal", "O'Brien & Co #1"];
  for (const name of names) {
    const { rows } = await db.query<{ name: string }>("select name from unnest($1::text[]) name where name ~* $2", [[...names, "abc", "aXb"], wholeName(name.toUpperCase())]);
    assert.deepEqual(rows.map((row) => row.name), [name]);
  }
  await db.close();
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
