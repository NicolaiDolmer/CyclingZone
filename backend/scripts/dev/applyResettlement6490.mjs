// #6490 / #9205: operator-only writer for the resettlement payload from
// resettle6490CancelledRaceSlot.mjs. Calculation approval is not production approval: the owner
// sees the live numbers and gives a go for exactly this step, and the backup
// (resettle6490CancelledRaceSlot.mjs --print-backup-sql) runs first, in the same session.
// Without --apply this only validates the file and prints its size and hash.
//
// Run (from backend/):
//   node scripts/dev/applyResettlement6490.mjs --plan=../balance-internals/6490/2026-12-04/resettle-apply-payload.json --approved-hash=<sha256>
//   infisical run --env=prod --silent -- node scripts/dev/applyResettlement6490.mjs --plan=... --approved-hash=<sha256> --apply --owner-go=6490-production
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { copenhagenDateString } from '../../lib/copenhagenTime.js';
import { MAX_APPLY_PAYLOAD_BYTES, assertSourceHashes } from './compensation6061Source.mjs';

const isIdList = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x);

export function validateResettleFile(raw, hash, now) {
  if (!/^[a-f0-9]{64}$/.test(hash ?? '') || createHash('sha256').update(raw).digest('hex') !== hash) throw new Error('Approved file hash mismatch');
  if (Buffer.byteLength(raw, 'utf8') > MAX_APPLY_PAYLOAD_BYTES) throw new Error('Slim resettlement payload required');
  const plan = JSON.parse(raw); const clock = new Date(now);
  if (!Number.isFinite(clock.getTime()) || !/^\d{4}-\d{2}-\d{2}$/.test(plan.through ?? '') || plan.through >= copenhagenDateString(clock)) throw new Error('Valid clock and closed cutoff required');
  const days = (plan.plans ?? []).reduce((n, p) => n + (p.days?.length ?? 0), 0);
  if (plan.issue !== 6490 || plan.policy !== 'current_plans_current_engine' || !Array.isArray(plan.plans) || !plan.plans.length
    || plan.summary?.riders !== plan.plans.length || plan.summary?.rider_days !== days) throw new Error('Verified resettlement plan required');
  if ('source_checks' in plan) throw new Error('Slim resettlement payload required');
  if (plan.plans.some((p) => p.days.some((d) => d.kind !== 'free_slot'))) throw new Error('Only free training slots can be resettled');
  const scope = plan.source_scope;
  if (!isIdList(scope?.rider_ids) || !isIdList(scope?.team_ids) || !isIdList(scope?.season_ids)) throw new Error('Complete source scope required');
  assertSourceHashes(plan.source_hashes);
  if (plan.plans.some((p) => !scope.rider_ids.includes(p.rider_id) || !scope.team_ids.includes(p.team_id) || !scope.season_ids.includes(p.season_id))) throw new Error('Resettlement plan outside source scope');
  return plan;
}

export function parseResettleApplyArgs(argv) {
  const opts = { apply: false, ownerGo: false };
  for (const arg of argv) {
    if (arg.startsWith('--plan=')) opts.path = arg.slice(7);
    else if (arg.startsWith('--approved-hash=')) opts.hash = arg.slice(16);
    else if (arg === '--apply') opts.apply = true;
    else if (arg === '--owner-go=6490-production') opts.ownerGo = true;
    else throw new Error('Unknown resettlement option');
  }
  if (!opts.path || !/^[a-f0-9]{64}$/.test(opts.hash ?? '')) throw new Error('--plan and exact --approved-hash required');
  if (opts.apply && !opts.ownerGo) throw new Error('Separate --owner-go=6490-production required after human production approval');
  return opts;
}

export async function runResettlement({ supabase, raw, hash, now, apply = false, ownerGo = false }) {
  const plan = validateResettleFile(raw, hash, now);
  if (!apply) return { dry_run: true, riders: plan.summary.riders, rider_days: plan.summary.rider_days, payload_bytes: Buffer.byteLength(raw, 'utf8'), approved_hash: hash };
  if (!ownerGo) throw new Error('Separate production owner-go required');
  const { data, error } = await supabase.rpc('apply_training_resettlement_6490', { p_plan_text: raw, p_approved_hash: hash, p_now: now });
  // Only the writer's own guard text is surfaced; anything carrying digits/ids stays hidden.
  if (error) {
    const text = String(error.message ?? '');
    const guard = /^[A-Za-z ;,()_.-]{1,200}$/.test(text) ? text : 'see database diagnostics';
    throw new Error(`Atomic resettlement failed (${guard}); nothing was written, repeat dry-run`);
  }
  if (data?.already_applied !== true && data?.rider_days !== plan.summary.rider_days) throw new Error('Unexpected resettlement result; verify receipts before retry');
  return data;
}

async function main() {
  const opts = parseResettleApplyArgs(process.argv.slice(2));
  const raw = readFileSync(resolve(opts.path), 'utf8');
  let supabase;
  if (opts.apply) {
    const { createClient } = await import('@supabase/supabase-js');
    supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  }
  console.log(JSON.stringify(await runResettlement({ supabase, raw, hash: opts.hash, now: new Date().toISOString(), apply: opts.apply, ownerGo: opts.ownerGo })));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
