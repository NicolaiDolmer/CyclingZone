# Player-submitted roadmap ideas (#6923, #7796, #7792)

PR #9051. Codex built the first draft on 2 December 2026 (design go 2/12; the original local-only proof is kept in the branch history at `b257ac9dd`, `scripts/local-player-ideas/`).

## What it does

- A beta manager submits an idea from its own roadmap tab, `/roadmap?tab=ideas` (form, similar ideas, My ideas, followed ideas). The tab only shows for managers with access; without access it falls back to Plan once login has resolved. The idea stays private until an admin approves the exact wording in `/admin/growth?tab=roadmap`.
- Vote list contract: an approved idea becomes a normal vote card (title, category, formatted Added date and vote buttons like every other row). Below the title it adds one compact line: "Player idea from {name}" (or "Player idea" without the name opt-in), a one-line English explanation, and Follow. A "Written in English" marker is added only when the UI language is not English. All labels come from i18n (en, da, es, fr, nl); the ideas themselves stay in English.
- An admin can archive a published player card from Growth (private reason to the author; followers removed).
- While typing, the manager sees similar public cards (`searchRoadmap`, #7796) and can follow one instead of creating a duplicate.
- Showing the manager name publicly is an explicit opt-in, checked against the current name at submit time.
- The author and followers get inbox notices when the idea opens for voting, is planned and goes live (#7792 receipts, one per item and recipient).

## Switch

`app_config.player_ideas_6923` (off|beta|on), seeded `off` by the migration. The frontend reads it through `GET /api/feature-flags` (`PLAYER_VISIBLE_FLAG_KEYS`); the database reads the same row in `community_ideas.intake_stage()`, so the server rejects new submissions and follows independently of the UI. Off: authors can still read their history and act on a pending revision, followers can unfollow, and admins can moderate existing submissions. Published cards stay on the public roadmap.

## Database

`database/2026-12-03-6923-player-ideas.sql` (auto-migrate after merge). Private tables live in the `community_ideas` schema with RLS on and no client grants; every access goes through the SECURITY DEFINER RPCs `player_ideas`, `player_ideas_public`, `player_ideas_legacy_review`, `player_ideas_legacy_live` and the service-only `player_ideas_retry_live`. Account deletion: a BEFORE DELETE trigger on `public.users` deletes private ideas and anonymizes published ones.

Growth reads legacy review cards through `GET /api/admin/roadmap/legacy-ideas` and confirms release through `POST /api/admin/roadmap/legacy-ideas/confirm-live`. Both require server-side admin authentication. This first step forwards the verified session so the existing RPCs can still check `auth.uid()`. After production verification, switch the endpoints to a service-only database interface before revoking the browser grants. The two public roadmap reads continue to use `player_ideas_public()` and `roadmap_vote_counts()`.

Proof: `backend/lib/testdb/playerIdeas6923.integration.test.js` runs the real migration twice on PGlite on top of the roadmap schema.

## Patch note (ready, added on ignition day)

The note is not in `frontend/src/data/patch-notes/pending/` yet: a pending note is numbered and shown at merge, while the switch is still off, so it would tell beta managers about a form they cannot see. It goes into `pending/6923-player-ideas.json` in the same change that sets `player_ideas_6923` to beta (same-day rule).

```json
{
  "changes": [
    {
      "category": "new",
      "audience": "player",
      "rollout": "beta",
      "flag": "player_ideas_6923",
      "topic": "Roadmap",
      "area": "interface",
      "en": {
        "title": "Suggest your own ideas for the roadmap, now in beta",
        "body": "Beta managers can now suggest ideas for the game from the new Ideas tab on the Roadmap. Your idea stays private until I have read it, and if I change the wording, you approve it first. You get a message when it opens for voting, is planned and goes live."
      },
      "da": {
        "title": "Foreslå dine egne idéer til roadmappen, nu i beta",
        "body": "Beta-managere kan nu foreslå idéer til spillet fra den nye Idéer-fane på Roadmap. Din idé er privat, indtil jeg har læst den, og ændrer jeg ordlyden, godkender du den først. Du får en besked, når den åbner for afstemning, bliver planlagt og går live."
      },
      "refs": [6923, 7796, 7792]
    }
  ]
}
```
