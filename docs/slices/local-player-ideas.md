# Player-submitted roadmap ideas · isolated draft

Build authorization was given on 2 December 2026 for a synthetic local draft. Base main is `763757e4d4a585b1944e40fcfaff389bb5eb09d9`. This proposal stays outside the migration runner.

## Existing contracts

- #6923 requires owner approval before public listing. Existing public cards use `roadmap_items.approved` plus status and public category restrictions. The Vote tab continues to use the canonical card ID and existing per-manager `roadmap_votes` unique key.
- #7796 builds on `searchRoadmap`. Similarity suggestions must use approved public cards, including when a moderator opens the player route. Follow is a separate opt-in and must survive a duplicate suggestion without crediting or voting for the submitter.
- #7792 selects approved shipped items whose delivery sweep is still pending, then claims one row per item and recipient. The historical sweep separates the receipt from the inbox write. A community milestone needs one database transaction for both writes. A merge, beta stage, or a generic “built” edit cannot provide player release evidence.
- The admin entry is `/admin/growth?tab=roadmap`. The player entry is `/roadmap?tab=vote`. Draft UI requires a development build and explicit local `VITE_LOCAL_PLAYER_IDEAS=true`. Server eligibility is evaluated independently.
- Rule 36 requires technical design review and a measured local PostgreSQL 17 baseline before the first PR. The proposal belongs outside the auto-applied migration directory. Independent schema review and separate owner authorization are required before taking it outside this draft.
- TASTE and MOBILE_TASTE require 44 CSS-pixel mobile targets. Verify both routes in light and dark at 390×844 and 1440×900, with public fallback text identified as English.

No public release or patch note accompanies this local-only draft. Phase-one vote queue and cap work is outside this change. All database examples use generated identities and the local fixture container.

## Running the draft

Both SQL files under `database/proposals/player-ideas*` are local review proposals. The PG17 fixture setup and replay commands are in `scripts/local-player-ideas/BASELINE.md`. The local `community_ideas.settings` row defaults off. The UI fixture opts in explicitly. The backend retry test opts in to the existing #7792 sweep with development mode and `LOCAL_PLAYER_IDEAS_DRAFT=true`.

The private author list is also reachable from an actionable revision notice. A former beta participant can still review an existing request or unsubscribe. Editors can correct whitespace and category directly. A change to wording or capitalization requires approval of the exact revision. English-language review is manual. Unflagged releases require explicit moderator confirmation. When a release flag is selected at planning, the server additionally checks public rollout before accepting completion.

Visual evidence and the joined browser harness use synthetic authentication for the surrounding game shell. The joined harness sends the ideas RPCs through real PostgREST with signed synthetic identities and PostgreSQL role enforcement. The local schema fixture covers the relevant repository migrations. Production equivalence, production scale, the complete live scheduler, independent schema sign-off and release authorization are outside the proof.

## Rollout boundaries for review

Install the core proposal before the legacy-follow proposal. Both depend on the existing roadmap and delivery-receipt migrations. Active manager eligibility also requires the team retirement column from #4753. The draft SQL does not register a live feature flag or enable public intake.

With the development opt-in absent, the player and Growth routes do not mount the new controls or call the ideas API. With the opt-in present and the database setting off, new submissions and follows are rejected. Prior authors can read their own history and act on a pending revision, and existing followers can unsubscribe. An admin can continue moderating existing submissions. The display of a published card belongs to the existing public roadmap: turning intake off does not retract owner-approved content. The anonymous RPC returns only approved public card metadata. Only authenticated callers can reach the private dispatcher. Public intake and a deployed beta require a separate rollout decision.

Applying either proposal creates persistent database objects. Disabling intake does not remove existing milestone receipts, subscriptions or retry work. The local service-only retry runs in the existing delivery sweep under an explicit development switch. Before enabling a deployed beta, review production-equivalent grants, schema, worker configuration, scheduler recovery, the unbounded listing queries and representative load. See the proof scripts for replay and synthetic lifecycle coverage.
