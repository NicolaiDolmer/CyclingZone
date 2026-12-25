import os from "node:os";

// Shared with the half-finalized race watch. Lease age is measured by PostgreSQL.
export const STAGE_CLAIM_LEASE_MS = 15 * 60 * 1000;

// The tables a stage writes to. The migration puts the ownership trigger on the same list.
export const STAGE_WRITE_TABLES = Object.freeze([
  "races", "seasons", "race_entries", "race_withdrawals", "race_simulation_runs",
  "race_simulation_rider_scores", "race_stage_engine_inputs", "race_stage_passages", "race_stage_moments",
  "race_stage_timelines", "race_incidents", "rider_condition", "training_race_loads", "rider_career_events",
  "rider_reputation_events", "board_profiles", "board_satisfaction_events", "notifications",
]);

const warned = new Set();
function warnOnce(message) {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(message);
}

/**
 * CZ_STAGE_CLAIM_9684: "on" or "off". Missing and empty mean off. A typing error also means off,
 * with a warning at startup: it must never be able to stop the races.
 */
export function stageClaimProtocol(value = process.env.CZ_STAGE_CLAIM_9684) {
  const wanted = String(value ?? "").trim();
  if (wanted === "on") return "on";
  if (wanted && wanted !== "off") warnOnce(`CZ_STAGE_CLAIM_9684 is neither "on" nor "off": the old stage claim is used (#9684)`);
  return "off";
}

// Tag each mutation on its own PostgREST builder, never on a shared client.
// The DB trigger checks ownership in the mutation's transaction, including
// writes made inside RPCs. Reads and unrelated users of the client are untouched.
function scopedClient(client, tag) {
  function tagged(builder) {
    return builder.setHeader("x-cz-stage-claim", tag);
  }
  return new Proxy(client, {
    get(target, prop) {
      if (prop === "rpc") return (...args) => tagged(target.rpc(...args));
      if (prop === "from") return table => new Proxy(target.from(table), {
        get(query, method) {
          if (["insert", "upsert", "delete", "update"].includes(method)) {
            // Never block the race for it, but say it: this write is not checked by the database.
            if (!STAGE_WRITE_TABLES.includes(table)) warnOnce(`Stage write to ${table} is not covered by the stage claim (#9684)`);
            return (...args) => tagged(query[method](...args));
          }
          const value = query[method];
          return typeof value === "function" ? value.bind(query) : value;
        },
      });
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const LOST = "Stage ownership changed"; // the text of P9684 in the migration
function lostClaim(cause) {
  return Object.assign(new Error(LOST, cause && { cause }), { status: 409, benign: true, stageClaimLost: true });
}

/** The claim, or null when the database does not have the functions yet. */
export async function tryClaimStage(supabase, { raceId, stageIndex }) {
  const identity = { p_race_id: raceId, p_stage_index: stageIndex };
  const { data, error } = await supabase.rpc("try_stage_claim_9684", {
    ...identity, p_host: os.hostname(), p_lease_ms: STAGE_CLAIM_LEASE_MS,
  });
  if (["PGRST202", "42883"].includes(error?.code)) {
    warnOnce("CZ_STAGE_CLAIM_9684 is on, but its database functions are missing: the old stage claim is used (#9684)");
    return null;
  }
  if (error) throw error;
  if (!data?.lease_id) {
    if (data && Object.hasOwn(data, "held_by")) return { claimed: false, heldBy: data.held_by ?? "unknown" };
    throw new Error("Missing stage claim response");
  }
  const leaseId = data.lease_id;
  async function write(action, payload = {}) {
    const { data: result, error: failure } = await supabase.rpc("stage_claim_write_9684", {
      ...identity, p_lease_id: leaseId, p_action: action, p_payload: payload,
    });
    if (failure?.code === "P9684") throw lostClaim();
    if (failure) throw failure;
    if (result == null) throw new Error("Missing stage claim write response");
    return result;
  }

  // Only a lost claim stops the stage. A network error proves nothing, and the database checks
  // the owner at every write anyway, so the stage goes on as it does with the old protocol.
  async function renew() {
    try {
      await write("renew");
    } catch (err) {
      if (err.stageClaimLost) throw err;
      console.error(`Stage claim renewal failed, the stage goes on: ${err.message}`);
    }
  }

  return {
    claimed: true,
    // A step often puts the database's refusal inside an error of its own. It is still a lost claim,
    // which is expected, and not a stage that failed.
    failure: err => !err?.stageClaimLost && String(err?.message).includes(LOST) ? lostClaim(err) : err,
    client: scopedClient(supabase, JSON.stringify({ race: raceId, stage: stageIndex, lease: leaseId })),
    renew,
    // The runner may have waited for reads since it entered the step. Check
    // again at dispatch. A callback already in flight cannot be recalled here.
    guardCallback: callback => callback && (async (...args) => {
      await renew();
      return callback(...args);
    }),
    // false: a later stage has written its result, and the marker is that stage's now.
    checkpoint: state => write("checkpoint", state == null ? {} : { state }),
    complete: totalStages => write("complete", { p_total_stages: totalStages }),
    cancel: action => ({ now }) => write(action, { at: now.toISOString() }),
    // Preserve stageResultRpc validation, cache invalidation and #9654 path selection.
    resultClient: {
      async rpc(name, args) {
        if (!["apply_stage_result", "apply_stage_result_with_finalize_9615"].includes(name) ||
            args.p_race_id !== raceId || args.p_stage_index !== stageIndex || args.p_stage_number !== stageIndex + 1) {
          throw new Error("Stage write does not match claim");
        }
        return { data: await write(name, args), error: null };
      },
    },
    async release() {
      // An expired attempt must never delete the next owner's claim, even on the same host.
      try {
        await write("release");
      } catch (err) {
        if (err.stageClaimLost) return; // the next owner has the claim: nothing to release
        // best-effort: preserve the simulation failure. Expiry still permits a later retry.
        console.error("Stage claim release failed:", err.message);
      }
    },
  };
}
