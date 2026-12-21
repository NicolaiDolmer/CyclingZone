import os from "node:os";

// Shared with the half-finalized race watch. Lease age is measured by PostgreSQL.
export const STAGE_CLAIM_LEASE_MS = 15 * 60 * 1000;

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

function lostClaim() {
  return Object.assign(new Error("Stage ownership changed"), { status: 409, benign: true });
}

export async function tryClaimStage(supabase, { raceId, stageIndex }) {
  const identity = { p_race_id: raceId, p_stage_index: stageIndex };
  const { data, error } = await supabase.rpc("try_stage_claim_9684", {
    ...identity, p_host: os.hostname(), p_lease_ms: STAGE_CLAIM_LEASE_MS,
  });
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

  return {
    claimed: true,
    client: scopedClient(supabase, JSON.stringify({ race: raceId, stage: stageIndex, lease: leaseId })),
    renew: () => write("renew"),
    // The runner may have waited for reads since it entered the step. Check
    // again at dispatch. A callback already in flight cannot be recalled here.
    guardCallback: callback => callback && (async (...args) => {
      await write("renew");
      return callback(...args);
    }),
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
        const { error: releaseError } = await supabase.from("race_stage_claims")
          .delete().eq("race_id", raceId).eq("stage_index", stageIndex).eq("lease_id", leaseId);
        if (releaseError) throw releaseError;
      } catch (err) {
        // best-effort: preserve the simulation failure. Expiry still permits a later retry.
        console.error("Stage claim release failed:", err.message);
      }
    },
  };
}
