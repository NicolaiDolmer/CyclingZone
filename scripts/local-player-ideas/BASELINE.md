# Local PG17 verification fixture

The dedicated fixture runs inside the Docker container `cz-ideas-local-pg17`, with Docker networking disabled and no port mapping. The shell bootstrap accepts only fresh database names prefixed with `cz_ideas_`. It refuses other container network modes and refuses to overwrite an existing database. It uses the repository's SQL and a minimal Supabase auth identity adapter modeled on the existing roadmap integration tests.

The pre-proposal fixture on main revision `763757e4d4a585b1944e40fcfaff389bb5eb09d9` reported PostgreSQL 17.12, two visible roadmap items, zero votes, zero inbox rows and no player_ideas RPC. A warm sequential scan of approved public items touched one shared buffer, returned two rows and took 0.011 ms on the first run and 0.015 ms on a second clean bootstrap. This measurement describes this tiny fixture only.

The fixture applies the reference schema, the roadmap item/vote and beta registry migrations, team retirement marker, anon-read rules, hub, service RPC and owner gate, horizon and rating rules, #7792 receipt and inbox type constraints, and the November and December category rules. Existing content-only and unrelated game migrations are excluded. The four accounts have synthetic public manager names distinct from usernames. The database proof sets role and JWT claim values directly. The browser proof uses a separate database due to deliberate inbox-failure injection here.

The three existing roadmap item triggers were present. The authenticated role had neither read nor insert access to existing delivery receipts. The unique receipt key was `(item_id,user_id)`. The source image digest observed at pull was `sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9`.

To recreate the container on a new machine, run `docker run -d --network none --name cz-ideas-local-pg17 -e POSTGRES_HOST_AUTH_METHOD=trust postgres@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9` and wait for `docker exec cz-ideas-local-pg17 pg_isready -U postgres` to report ready. The bootstrap drives psql through Docker exec.

To reproduce from the integrated worktree with a fresh database on the isolated container:

```bash
scripts/local-player-ideas/pg17-baseline.sh cz_ideas_replay
docker exec -i cz-ideas-local-pg17 psql -Xq -v ON_ERROR_STOP=1 -U postgres -d cz_ideas_replay < database/proposals/player-ideas.sql
docker exec -i cz-ideas-local-pg17 psql -Xq -v ON_ERROR_STOP=1 -U postgres -d cz_ideas_replay < database/proposals/player-ideas-legacy-follow.sql
docker exec -i cz-ideas-local-pg17 psql -Xq -v ON_ERROR_STOP=1 -U postgres -d cz_ideas_replay < scripts/local-player-ideas/erasure-retry-proof.sql
docker exec -i cz-ideas-local-pg17 psql -Xq -v ON_ERROR_STOP=1 -U postgres -d cz_ideas_replay < scripts/local-player-ideas/legacy-proof.sql
python3 scripts/local-player-ideas/pg17-proof.py cz_ideas_replay
scripts/local-player-ideas/pg17-reapply.sh cz_ideas_replay
```

Run both transaction-scoped SQL proofs on the clean fixture. The erasure proof covers author removal and submission retries. The legacy proof exercises subscriber history, failure and retry in a transaction that rolls back. The workflow proof then builds permanent synthetic rows and disables its beta gate. Reapplication fingerprints ten tables, including this off setting and a nonempty retry queue with attempts recorded. Neither pending delivery nor historical cards should generate inbox rows on install or reapplication.
