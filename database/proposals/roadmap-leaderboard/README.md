# Local roadmap contribution contract

These inputs are synthetic contracts for trusted server adapters. The files sit outside the production migration path. To reproduce in an isolated PostgreSQL 17 instance with an empty database named `leaderboard_draft`, run the three files in order with `psql -X -v ON_ERROR_STOP=1`: `schema.sql`, `fixtures.sql`, then `test.sql`. The tests roll back their changes. The initial schema creates local reader and publisher roles. From this directory, these commands recreate the evidence with a new network-isolated container:

```sh
docker run -d --name cz-roadmap-preview-pg17 --network none --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=leaderboard_draft postgres:17-alpine
until docker exec cz-roadmap-preview-pg17 psql -XqAt -U postgres -d leaderboard_draft -c 'SELECT 1' >/dev/null 2>&1; do sleep 1; done
for file in schema.sql fixtures.sql test.sql; do
  docker exec -i cz-roadmap-preview-pg17 psql -X -v ON_ERROR_STOP=1 -U postgres -d leaderboard_draft < "$file" || exit 1
done
docker exec cz-roadmap-preview-pg17 psql -X -U postgres -d leaderboard_draft \
  -c 'SET ROLE leaderboard_reader; SELECT * FROM leaderboard_api.tallies(2);'
```


## Inputs

- The directory adapter supplies unique public manager handles. Current game-season resolution belongs on the server; the HTTP adapter passes the selected integer season or NULL for all time.
- An observation is an attestation of both the canonical idea and the dated ballot by a trusted writer. The idea axis must carry a 1–6 score. Importance alone and Ved ikke receive no rating credit. Count the earliest dated numeric evidence per manager and canonical idea across ballot observations and exact launch snapshots. Later edits and withdrawals preserve that first season. A snapshot at launch cannot, on its own, establish a strictly pre-launch rating. An empty ballot never establishes a first season. Historical alias resolution and ballot proof must come from an independently verified source. An unresolved alias stays outside the contract.
- Only a verified first live milestone can call `record_launch`. A planned, approved, rotated, hidden, declined or beta-only or pre-launch withdrawn item supplies no release. The call atomically records the timestamp, game season, and exact available launch-time idea scores. A dedicated NOLOGIN publisher has execute permission on this fixed-search-path function. Its direct table access is denied. A repeated launch attempt conflicts with the original canonical receipt. Later retirement or re-release preserves the original launch and season. A trusted pre-live observation proves shipped participation even when the exact launch-time score is unavailable. For strong support, the publisher freezes whether the latest server-attested strictly pre-live ballot has the exact 5–6 idea score in the launch snapshot. A conflicting tied timestamp leaves that proof unknown. Ballots discovered after the snapshot cannot retroactively establish support. An earlier 6, a later edit, a 6 for importance, and a high-voter notification receipt cannot establish that snapshot.
- Phase 2 must supply an accepted canonical community suggestion and its private original author, independently of public card attribution. The fixture mocks that accepted relationship. The relationship must have been accepted by the verified first launch; later retroactive acceptance supplies no delivered milestone. Submitted-only, follow and duplicate relationships cannot earn authorship credit.
- The current latest-vote upsert and client timestamp are outside this evidence contract. No backfill, history reconciliation or production adapter is included. Totals measure verified contributions. A displayed zero does not establish complete history.

## Public reader

`leaderboard_api.tallies(integer)` returns exactly `handle, rated, shipped, strong, authored`. It returns managers with one or more verified contributions in the selected scope. The default database order uses the handle with C collation. The reader role can execute only this aggregate in the draft schemas. It cannot query individual scores, timestamps, release relations or authors. A production design would require a separately reviewed trusted evidence writer, authenticated reader mapping, launch-time capture and canonical Phase 2 author integration.
