# Roadmap leaderboard preview (#9108)

The local preview reads the existing #9123 evidence contract. It runs the #9051 schema, deployed log migration and draft aggregate reader in an in-memory PostgreSQL 17 (PGlite) database with synthetic managers and a controlled clock. The local HTTP handler returns the manager name, synthetic public team ID for the profile link, and four totals. There is no production reader migration. The roadmap link and route require both the Vite development mode and the opt-in the loopback launcher sets.

## Reproduce

From the repository root in PowerShell, with the worktree dependencies installed:

```powershell
$fixturePg17 = Join-Path (Get-Location) 'node_modules/.cache/cz-pg17'
npm install --prefix $fixturePg17 --no-save --no-package-lock @electric-sql/pglite@0.3.14
$env:CZ_PGLITE17 = Join-Path $fixturePg17 'node_modules/@electric-sql/pglite/dist/index.js'
pwsh -File scripts/verify-lock.ps1 -Max 2 -- node --test scripts/roadmap-leaderboard/contribution-log.pg.test.mjs
Set-Location frontend
node scripts/local-roadmap-leaderboard.mjs
```

Open `http://127.0.0.1:4186/roadmap` in the browser and choose the leaderboard. In another terminal, from `frontend/`, run:

```powershell
pwsh -File ../scripts/verify-lock.ps1 -Max 2 -- node tests/e2e/roadmap-contribution-draft.shots.ts
```

Set `CZ_ROADMAP_PREVIEW_PORT` in both terminals to use a different loopback port. Playwright uses its installed Chromium unless `CHROMIUM_PATH` points to a local Chromium browser. The browser test blocks external requests and covers both themes and all five languages at 1440, 390 and 320 px. The synthetic fixture includes a very long name and a regular two-word name. The compact mobile view (up to 640 px) gives the name 46% of the table and clamps it to two lines. Short headers retain the full accessible labels. Full table uses the whole labels and permits horizontal scrolling while the name column stays visible. Desktop uses single-line ellipsis. Only clipped names open a tooltip. A touch on the truncated link shows the name, and a second touch opens the manager profile route. The regular sign-in guard applies. The local adapter links synthetic teams only. A future release must expose the public team ID from the same manager grouping as the aggregate.

## Observed fixture row

| Manager | Ideas rated | Shipped ideas rated | Shipped ideas supported | Own ideas live |
| --- | ---: | ---: | ---: | ---: |
| Preview Cirrus, before | 1 | 0 | 0 | 0 |
| Preview Cirrus, after | 2 | 1 | 1 | 1 |

The next verified idea rating increases the first count. Its first player-live delivery increases the next two counts because the log proves a 6 before launch. The later edit to 2 leaves those counts intact. A different idea submitted anonymously by Cirrus goes live and adds the authorship count. A rating seeded at the start of the log contributes to All time only. The reader sends no individual vote, item, timestamp or attribution flag. The owner accepted that changes in aggregates can reveal who authored or supported a newly delivered idea in [#9108](https://github.com/NicolaiDolmer/CyclingZone/issues/9108#issuecomment-7396653553).

New screenshots are under [9108-table](../../pr-screens/roadmap-contributions/9108-table). The earlier screenshots and Docker fixture remain in prototype commit `cb77ea2d`.

Patch notes and the detailed contribution explanations in Help belong to an approved rollout. The owner requires approved screenshots, clean independent review, translations and the player-ideas beta (#9107) before the leaderboard beta. Beta lasts about one week. Each activation requires the owner’s approval.
