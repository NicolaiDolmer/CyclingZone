# Forslag: ryddet-mærket gemmes i samme transaktion som truppen (#9504)

Status: **godkendt som teknisk retning og bygget, ikke kørt.**
- Trin 1, migrationen `database/2026-12-17-9504-clear-mark-in-selection-rpc.sql`: PR #9533 (kladde) med prøver på en rigtig PostgreSQL.
- Trin 2, oprydningen i de to PUT-ruter: denne gren (#9506).

**Trin 2 må først merges, når #9533 er kørt og efterprøvet på prod.** Ellers gemmes en ryddet trup uden mærke.

## Hvorfor

Mærket (`race_entry_clears`) skrives i dag af appen før og efter `replace_manager_race_selections`, altså uden for
gem-transaktionen (`saveWithClearMarks`, `dropClearMarks`). Tre runder lapper har ikke gjort det sikkert. To fund er
bekræftet med prøver, der fejler på `fix/9504-workbench-clear` @ 42cbcb29 (prøvekoden står nederst):

1. **To faner.** A sætter mærket. B starter et gem med ryttere. A tømmer truppen. A's anden mærkeskrivning fejler, men
   mærket fra trin 1 findes, så A melder succes. Derefter sletter B's oprydning mærker ældre end B's start: truppen er
   tom uden mærke, og assistenten fylder den. Appen kan ikke lukke det: tjek og oprydning er to kald uden lås.
2. **Delvis lagring.** Et gem på et løb, der allerede var tomt, afvises (fx `selection_race_started`). Oprydningen
   beholder mærket, fordi løbet er tomt, og holdet mister assistentens udtagelse, selvom intet blev gemt.

## Forslaget

Én funktion gør begge dele: `replace_manager_race_selections` får et valgfrit felt `cleared` pr. ændring i `p_changes`.
Signaturen er uændret, så rettigheder (`service_role`) og andre kaldere (automatikkerne bruger egne RPC'er) røres ikke.
Hele funktionen kører allerede under holdets advisory-lås (`pg_try_advisory_xact_lock(hashtext(p_team_id))`), så to
fanes gem for samme hold kører efter hinanden. Ruller gemmet tilbage, ruller mærket med tilbage.

Ændringen i løkken over `p_changes`, lige efter `race_entry_days_rebuild(v_race_id, p_team_id)`:

```sql
    -- #9504: mærket følger truppen i samme transaktion.
    if v_len > 0 then
      -- Ryttere udtaget manuelt: et gammelt "ryddet" gælder ikke længere.
      delete from public.race_entry_clears where race_id = v_race_id and team_id = p_team_id;
    elsif coalesce((v_change->>'cleared')::boolean, false) then
      insert into public.race_entry_clears (race_id, team_id, cleared_at)
      values (v_race_id, p_team_id, p_now)
      on conflict (race_id, team_id) do update set cleared_at = excluded.cleared_at;
    end if;
    -- Tom uden flag (den gamle side, andre klienter): mærket røres ikke, som i dag.
```

Hele filen ville være `database/<dato>-9504-clear-mark-in-selection-rpc.sql`: `create or replace function` med den
nuværende krop fra `database/2026-10-28-7153-manager-selection-rejoin.sql` plus blokken ovenfor, og de samme
`REVOKE`/`GRANT`-linjer.

## Appen bagefter

- `saveSelectionBulk` sender `cleared: true` med i ændringen, når `isConfirmedClear` gælder.
- `PUT /races/:id/selection` og `PUT /races/selection/bulk`: `saveWithClearMarks` og `dropClearMarks` fjernes fra
  begge ruter; `undoClearMarks`, `findEmptyUnmarkedRaces` og genforsøgene på mærket forsvinder med dem.
- "Ryd dag/alt" (`/races/distribution/clear`) har sin egen sti og er ikke en del af dette.

## Rækkefølge og risiko

- Migrationen skal være kørt og efterprøvet, før backend holder op med selv at skrive mærket. Ellers er der et vindue,
  hvor en ryddet trup gemmes uden mærke. To trin: (1) migration (funktionen forstår `cleared`, appen skriver stadig
  selv mærket som nu: harmløst dobbelt), (2) backend fjerner sin egen mærkekode.
- Ingen datareparation, ingen ændring af tabellen.

## Prøverne, der fejler i dag

Kører i `backend/lib/clearedSquad9504.test.js`'s harness (tilføjet nederst i filen):

```js
for (const [name, put] of [["ét løb", single], ["mange løb", bulk]]) {
  test(`${name}: to faner: Ryd melder succes, og et forsinket gem med ryttere sletter mærket bagefter`, async (t) => {
    const supabase = await withRiders(t, { failMark: (n) => n === 2 });
    let release, pB;
    const gate = new Promise((r) => { release = r; });
    const aSave = async () => {
      pB = put(supabase, { rider_ids: ["r1"], captain_id: "r1" }, async () => { await gate; });
      await new Promise((r) => setTimeout(r, 10));
      await removeRiders(supabase.db, RACE[0]);
    };
    const res = await put(supabase, CLEAR, aSave);
    release();
    await pB;
    assert.equal(res.code, 200);
    assert.equal(await isCleared(supabase, RACE[0]), true); // fejler: false
  });

  test(`${name}: delvis lagring: et afvist gem på et tomt løb efterlader intet nyt mærke`, async (t) => {
    const supabase = client(await database(t));
    const rejected = async () => { const e = new Error("afvist"); e.code = "selection_race_started"; throw e; };
    assert.equal((await put(supabase, CLEAR, rejected)).code, 409);
    assert.equal(await isCleared(supabase, RACE[0]), false); // fejler: true
  });
}
```

Med funktionen ovenfor skal prøverne køre mod selve SQL-funktionen (fx i PGlite, som harnessen allerede bruger),
fordi mærket så ikke længere skrives af appen.
