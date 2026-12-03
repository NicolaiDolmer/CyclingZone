# Roadmap contribution preview

This local branch, `draft/contributions-preview`, reuses draft `cb7bd8d4` on main `1314436c4dbd0a0700e7224ea17465ca324630c8`. Main includes #9043 at `94811a92`. On 3 December 2026 the public GitHub API showed #9051 open at `0bf5d4fec` (previous check: `3d69d7a6b`). That branch seeds `player_ideas_6923` off. Runtime flag state was outside the scope of this check.

## Run privately

Set up the [network-isolated PostgreSQL 17 fixture](../../database/proposals/roadmap-leaderboard/README.md). From the repository root:

```sh
node scripts/roadmap-leaderboard/replay-queue.mjs queue-ballot.json
cd frontend
npm ci
CZ_DRAFT_VIEWER_TOKEN=synthetic-review-browser node scripts/local-roadmap-leaderboard.mjs
```

Open the local Roadmap at `http://127.0.0.1:4186/roadmap` and choose the leaderboard link. The launcher binds to loopback and restricts the browser to the local origin. `/roadmap/feedback` shows the formal public decision fixture. `/roadmap/my-feedback` reads the private session fixture. The test provides its synthetic cookie.

## Evidence and boundaries

- The existing queue was exercised through `/roadmap?tab=vote` with synthetic login and mocked persistence. A successful browser POST with idea score 4 and importance 6 was captured. The replay reads only the synthetic identifiers and score axes. It replays this observation through a separate local PG database, applies a pre-live edit to 5, crosses a season boundary, records the first public release, then applies a post-live edit to 2. Assertions read the actual public HTTP adapter at each step. The replay explicitly supplies trusted test times and seasons. It does not trust a client timestamp.
- The first verifiable numerical idea score establishes the rating season. A snapshot can establish a numerical rating at live. Strictly earlier evidence is required for pre-live credit. Importance alone and “Ved ikke” contribute zero ideas. Support additionally requires the verified pre-live 5–6 to match the frozen first-live snapshot. A later vote cannot establish support retroactively.
- #9051 was inspected read-only. Its private canonical relation uses `author`, `item_id` and accepted status, with separate public byline opt-in and follows. The mock replays a verified canonical acceptance event and distinguishes a duplicate sharing the same item ID, a follower and an anonymous byline. Planned/beta carries no live-release receipt. No real #9051 functions, author identities or production records were used.
- A public response contains the handle and four counts only. The SQL reader cannot query private evidence tables. Neither public cards nor public responses expose a per-item author relationship. A rare release can still allow inference from changes to public aggregate counts over time. The preview does not establish protection against that inference.
- Historic duplicate IDs, the latest upsert and its client timestamp, and high-voter notification receipts are excluded as launch proof. No historical reconciliation was run.
- Browser verification covers the 10/20/30 queue cap and filters, failed save/retry, default season, all-time view, both sort directions, 44px controls, touch emulation, painted keyboard focus and no mobile horizontal overflow. Eight combinations cover Danish/English, 390×844/1440×900, and light/dark. Guest denial, private own-score and public formal-decline separation were exercised in both languages. [Screenshots and 10-second recording](../../pr-screens/roadmap-contributions/preview).
- 129 targeted Node tests passed. PostgreSQL 17.12 assertions and the captured-ballot replay passed. To reproduce the browser matrix on the running fixture:

```sh
cd frontend
CZ_DRAFT_VIEWER_TOKEN=synthetic-review-browser node tests/e2e/roadmap-contribution-draft.shots.ts
```

## Before beta

The real vote transaction needs a private append-only observation with server time, canonical ID and game season. The first verified player-live transaction needs to freeze the score snapshot and author milestone. The handle directory, real authenticated own-score reader, formal editorial decisions and permissions need their production mappings. The local adapter uses fixture season 2 and a fixed synthetic reviewer. Production permissions, device hardware, other browser engines, end-to-end integration with the real Phase 2 implementation and release CI remain unverified. Independent review and separate approval precede beta. Patch notes are deferred until release.

Planning estimate after the necessary source contracts and staging permissions are available: 3–5 engineering days elapsed, excluding waits for #9051, review scheduling and owner approval. Evidence capture/season resolution (1–2 days) and the private Phase 2 author and live adapter (1–2 days) can proceed in parallel. Private viewer/auth integration and UI regression checks can also proceed separately. Allow another 1–2 days for integrated PG/staging verification, review of disclosure risk and device testing. Waiting for actual delivery proof can take longer than the engineering work; a counter only shows verifiable contributions.
