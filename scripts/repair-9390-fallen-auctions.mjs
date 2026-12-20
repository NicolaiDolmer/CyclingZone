#!/usr/bin/env node
// #9390 data repair: auctions that "fell" before the fix but are stored as
// 'completed' with a winner, although the winner never paid and never got the
// rider. #9401 already hides them from the purchase lists; this script makes the
// stored state true: completed -> cancelled.
//
// Candidate = status 'completed', a winner (current_bidder_id) is set, and NONE of:
//   - a negative finance row for the winner on this auction (he paid),
//   - a finance row with key auction_winner:<id> / youth_auction_winner:<id>,
//   - a rider ownership event for this auction (the rider was delivered).
// The last rule leaves out a delivered-but-unpaid auction: that is another error
// and needs its own decision (none in prod on 20/12). An ownership event of a
// LATER auction of the same rider does not count: the rider was sold again.
//
// Action per candidate: status -> 'cancelled', cancelled_at = actual_end (the
// moment it fell), the value snapshot (*_at_close) cleared. The full before-state
// is written to a JSON archive first (rule 38); --apply refuses to write without it.
//
// Usage:
//   infisical run --env=prod -- node scripts/repair-9390-fallen-auctions.mjs                 (dry-run, default)
//   infisical run --env=prod -- node scripts/repair-9390-fallen-auctions.mjs --apply --archive <file.json>   (owner go only)
//
// Dry-run is the DEFAULT and writes nothing. --apply is owner-gated: agents never
// run it. Idempotent: the update only hits rows that are still 'completed'.

import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const WINNER_KEY_PREFIXES = ["auction_winner:", "youth_auction_winner:"];

/**
 * PURE: which completed auctions with a winner fell (no payment, no delivery).
 * @returns {{ candidates: object[], deliveredUnpaid: object[] }}
 */
export function classifyFallenAuctions({ auctions, financeRows, ownershipEvents }) {
  const paid = new Set();
  for (const f of financeRows ?? []) {
    const key = String(f.idempotency_key ?? "");
    for (const prefix of WINNER_KEY_PREFIXES) {
      if (key.startsWith(prefix)) paid.add(key.slice(prefix.length));
    }
    if (f.related_entity_type === "auction" && Number(f.amount) < 0 && f.related_entity_id) {
      paid.add(`${f.related_entity_id}|${f.team_id}`);
    }
  }
  const delivered = new Set((ownershipEvents ?? [])
    .filter((e) => e.related_entity_type === "auction" && e.related_entity_id)
    .map((e) => e.related_entity_id));

  const candidates = [];
  const deliveredUnpaid = [];
  for (const a of auctions ?? []) {
    if (a.status !== "completed" || !a.current_bidder_id) continue;
    if (paid.has(a.id) || paid.has(`${a.id}|${a.current_bidder_id}`)) continue;
    if (delivered.has(a.id)) deliveredUnpaid.push(a);
    else candidates.push(a);
  }
  return { candidates, deliveredUnpaid };
}

async function fetchAll(supabase, table, select, apply) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase.from(table).select(select).order("id", { ascending: true }).range(from, from + 999);
    if (apply) q = apply(q);
    const { data, error } = await q;
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

function chunks(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export async function run({ supabase, apply = false, archivePath = null, log = console.log, write = writeFile } = {}) {
  const auctions = await fetchAll(supabase, "auctions", "*",
    (q) => q.eq("status", "completed").not("current_bidder_id", "is", null));
  const ids = auctions.map((a) => a.id);
  const financeRows = [];
  const ownershipEvents = [];
  // Small parts: the ids travel in the URL.
  for (const part of chunks(ids, 40)) {
    financeRows.push(...await fetchAll(supabase, "finance_transactions",
      "id, team_id, amount, related_entity_type, related_entity_id, idempotency_key",
      (q) => q.in("related_entity_id", part)));
    financeRows.push(...await fetchAll(supabase, "finance_transactions",
      "id, team_id, amount, related_entity_type, related_entity_id, idempotency_key",
      (q) => q.in("idempotency_key", part.flatMap((id) => WINNER_KEY_PREFIXES.map((p) => p + id)))));
    ownershipEvents.push(...await fetchAll(supabase, "rider_ownership_events",
      "id, related_entity_type, related_entity_id",
      (q) => q.in("related_entity_id", part)));
  }
  const { candidates, deliveredUnpaid } = classifyFallenAuctions({ auctions, financeRows, ownershipEvents });

  log(`completed auctions with a winner: ${auctions.length}`);
  log(`fell (no payment, no delivery) -> cancel: ${candidates.length}`);
  for (const a of candidates) log(`  cancel  ${a.id} ended ${a.actual_end ?? a.calculated_end}`);
  log(`delivered without payment (left out, own decision): ${deliveredUnpaid.length}`);
  for (const a of deliveredUnpaid) log(`  skip    ${a.id} ended ${a.actual_end ?? a.calculated_end}`);

  if (!apply) {
    log("dry-run: nothing written. --apply --archive <file> needs the owner's go.");
    return { candidates, deliveredUnpaid, cancelled: 0 };
  }
  if (!archivePath) throw new Error("--apply needs --archive <file.json> (rule 38: before-state first)");
  // "wx": never overwrite an earlier archive (a retry would lose its before-images).
  await write(archivePath, JSON.stringify({ issue: 9390, taken_at: new Date().toISOString(), auctions: candidates }, null, 2), { flag: "wx" });
  log(`archive written: ${archivePath}`);

  let cancelled = 0;
  for (const a of candidates) {
    const { data, error } = await supabase.from("auctions")
      .update({
        status: "cancelled",
        cancelled_at: a.actual_end ?? a.calculated_end ?? null,
        rider_market_value_at_close: null,
        rider_base_value_at_close: null,
      })
      .eq("id", a.id).eq("status", "completed")
      .select("id");
    if (error) throw new Error(`auction ${a.id}: ${error.message}`);
    cancelled += (data ?? []).length;
  }
  log(`cancelled: ${cancelled}`);
  return { candidates, deliveredUnpaid, cancelled };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { createClient } = await import("@supabase/supabase-js");
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_KEY required (run via infisical).");
    process.exit(2);
  }
  const at = process.argv.indexOf("--archive");
  const supabase = createClient(url, key, { auth: { persistSession: false } });
  await run({
    supabase,
    apply: process.argv.includes("--apply"),
    archivePath: at > 0 ? process.argv[at + 1] : null,
  });
}
