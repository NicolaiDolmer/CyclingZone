# Roadmap contribution leaderboard — local review draft

Base main is `763757e4d4a585b1944e40fcfaff389bb5eb09d9`. The isolated branch is `draft/roadmap-contributions`. Its current revision is available with `git rev-parse draft/roadmap-contributions`. All verification uses synthetic data. The endpoints and routes serve a local review build only.

## Review the draft

Use the [PostgreSQL 17 instructions](../../database/proposals/roadmap-leaderboard/README.md) to recreate the private fixture and run its assertions in a new network-isolated container. The checked-out frontend uses its lockfile. In `frontend/`, run `npm ci` if needed, then:

```sh
CZ_DRAFT_VIEWER_TOKEN=synthetic-review-browser node scripts/local-roadmap-leaderboard.mjs
```

The server binds to loopback port 4186. Open `/roadmap/contributions` for the default seasonal list and the separate all-time tab. Open `/roadmap/feedback` for the public formal-decline explanation and `/roadmap/my-feedback` for the authenticated self-score fixture. The browser test supplies the synthetic session cookie for the private route. The launcher supplies loopback service URLs and restricts browser requests to its origin.

## Verification

- Native PostgreSQL 17.12 ran all SQL assertions, including the first verifiable numeric season, exact launch snapshot, strict pre-launch cutoff, prior-season ratings, low and neutral scores, edits, withdrawal and canonical authorship. Six public handles have qualifying contributions in the test data.
- An exact numeric launch snapshot supplies dated evidence for the rated column. By itself it cannot earn strictly pre-launch credit. A pre-launch numeric rating on either ballot axis proves participation; only an exact 5 or 6 on the idea axis at launch earns the third column.
- The local reader saw five public fields. Attempts to read private snapshot/author data failed. The local publisher could record an atomic first launch and could neither append another individual score nor replace a release. Withdrawn pre-launch ideas earned no delivery credit. The mock of a later retirement preserved the original verified delivery.
- 125 targeted Node tests passed across existing roadmap behavior, sorting, HTTP projection, error handling and private fixture authorization. One additional EN/DA rendered-component test covered formal decline, all six private scores, absent score, rotation, hiding, withdrawal, and open state.
- Chromium used the actual app route and the local PG-backed API at 390×844 and 1440×900, in light and dark. It exercised both periods, all four sort choices and directions, checked 44px controls and horizontal overflow, and exercised the separate public and private feedback views. Mobile touch was emulated. The four captures are in [pr-screens/roadmap-contributions](../../pr-screens/roadmap-contributions).
- Frontend TypeScript checking and the repository frontend lint command passed. The draft received a local read-only code review. Both findings were corrected and rechecked.

From the repository root:

```sh
node --test frontend/src/lib/roadmap*.test.* frontend/src/pages/RoadmapPage.test.js frontend/src/components/roadmapContributions/publicRows.test.ts scripts/roadmap-leaderboard/*.test.mjs frontend/tests/e2e/roadmap-decline-contract.test.ts
cd frontend
npm run typecheck
CZ_DRAFT_VIEWER_TOKEN=synthetic-review-browser node tests/e2e/roadmap-contribution-draft.shots.ts
```

## Integration and release gates

The local season adapter uses fixture season 2. Production needs an authoritative game-season resolver, verified public handle directory, dated canonical evidence and a transactional capture at actual launch. Phase 1’s vote writer and Phase 2’s private accepted original-author relationship require integration and review. The mock distinguishes acceptance from first live delivery. Card bylines and follower/duplicate records cannot establish that relationship. The formal decision and authenticated own-score source are also synthetic contracts.

The historical duplicate-ID incident (#6324), client-dated latest-row upserts and the idea-or-importance receipt (#7792) cannot establish an exact pre-launch idea score. The draft deliberately performs no history reconciliation. Displayed tallies cover verifiable contributions; they cannot establish how complete the historical record is.

Browser evidence covers Chromium with emulated touch. Physical devices, production permission mapping, release copy, repository-wide release CI and production behavior remain unverified. Patch notes are deferred until a release is proposed. Independent release review and separate owner approval are required.
