# Recorded race-load recovery

Contracts: [training](../../docs/TRAINING_RULES.md) and [race engine](../../docs/RACE_ENGINE_RULES.md). Normal full simulation under normalized condition ownership accepts only one canonical date. This recovery command handles already-written stages across original dates without re-simulation.

Run with the existing backend service environment:

```powershell
node backend/scripts/recoverRecordedRaceLoads.mjs --race=<race-id>
node backend/scripts/recoverRecordedRaceLoads.mjs --race=<race-id> --stages=1,2
```

Both commands are read-only. Review stage dates, missing-load counts and blockers. Original immutable starter and effort/load snapshots, canonical calendar rows and durable result-write evidence are required. Missing snapshots fail closed; current rider abilities, condition and current orders cannot replace historical inputs.

Only after the owner's explicit **kør**, pause the scheduler and positively verify that existing race finalizers have drained. Repeat the dry-run, then append `--apply`. Each stage records its original loads atomically; repeating the command does not add them twice. A state change rejects that stage and requires a fresh dry-run. Earlier successful stages remain safe to retry.

Recovery preserves current abilities, form, fatigue and injuries. Late loads for incomplete settlements remain unapplied reconciliation evidence. Missing loads for an already complete settlement are blocked for separate review.

The default mode repairs **load recording and the durable fatigue step only**. Unfinished races receive `finalize_state.condition_recovery_hold`; normal full/stage runners reject that hold. It never clears the hold or claims the race complete.

## Complete a recoverable finalization tail

```powershell
node backend/scripts/recoverRecordedRaceLoads.mjs --race=<race-id> --complete
node backend/scripts/recoverRecordedRaceLoads.mjs --race=<race-id> --complete --apply
```

The second command still requires owner **kør**, scheduler pause and observed drain. Completion requires original results and load snapshots for every canonical stage, the original final GC, and durable final-stage `write`, `enrichment`, `standings`, `board` and `notify` marks. It restores loads, prepares completion with a retained hold, recomputes season counters and ranking views from stored results, and invokes existing guarded deferred-transfer/academy flushes scoped to original participants. Those pending operations may send their normal arrival notifications; old race-result notifications and board effects are never replayed. Normal prize processing remains protected by its existing payout receipts.

Only after the idempotent tail succeeds does completion clear the hold. A crash retains the prepared marker; repeat `--complete --apply` to resume. Completed races return idempotently. Original results, current abilities, condition and injuries are not regenerated.

Missing `board` or `notify` marks are **concrete evidence blockers**, not an invitation to rerun the ordinary finalizer. `boardWeekendFinalization.js` computes changes from current profiles; its view-only event log can be missing after profile writes. The original pre-board state/evaluation or durable completion proof is needed. Missing notification proof requires the original delivery/outbox receipt because attempt-once sending can have succeeded before its marker. Missing results, stages or immutable inputs likewise require authoritative evidence. This command refuses those cases without pretending to finish them.

## Release a stage race held by the stage-date guard (#9248)

The owner chose on 6/12: **alarm + Claude releases**. A later stage that reaches its training-date settlement deadline (from 01:45 the next day) or finds a starter with a final settlement is held: `finalize_state.condition_recovery_hold` with reason `stage_date_settled`. Nothing runs automatically after the date. The scheduler skips the race. The half-finalization watch reports it as `held_for_review` in the ops channel (Discord, pings the owner): immediately when the list of held races changes, otherwise once a day.

```powershell
node backend/scripts/releaseSettledDateHold.mjs --race=<race-id>
node backend/scripts/releaseSettledDateHold.mjs --race=<race-id> --apply --expect-updated-at=<finalizeUpdatedAt from the dry-run>
```

The first command is read-only. It reports the held stage and date, the starters (the stage-1 field minus abandoned riders, as the engine counts them), how many have a final settlement (`blockingRiderIds`) and how many are not settled yet, every blocker, and `finalizeUpdatedAt`. Run `--apply` only after the owner's explicit **kør** on that dry-run, with its `finalizeUpdatedAt`: apply refuses if the race changed after the approved dry-run.

Release is allowed only when all of these hold:

- the hold is the stage-date guard's, on a later stage (2 or more) that has not been written or simulated (`done` is empty, no `race_simulation_runs` row);
- the race is `scheduled`, not cancelled, and `stages_completed` is the stage before the held one;
- the stage date is unchanged since the hold;
- no starter has a final settlement on the date, and every expected starter is settled as `needs_reconciliation`, so the ledger accepts the stage load.

Apply replaces the whole marker with a one-time `condition_recovery_release` for exactly that stage and date, without a step marker. The scheduler therefore picks the stage up as an ordinary due stage (stale-tick guard and daily cap apply), never as a resume. On the next tick the engine runs the stage once and re-checks the same rule. If a starter has a final settlement by then, or someone is not settled yet, the race is held again with a new alarm. The marker disappears when the stage's first finalization step is written. If the engine cannot read the marker at run time, it fails closed: it holds the race again, which raises a new alarm and needs a new release.

A starter with a **final** settlement on the date blocks release: his load can never be recorded. That case is an open owner decision (#9248). A hold after a stage was written (the ledger rejected the fatigue step) is not a release case. Use the recovery commands above for it.
