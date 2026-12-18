# Patch notes: fragmenter i `pending/`, udgivne noter i `released/`

- `released/<version>.json`: én fil pr. udgivet udgave. Det er dem, spillerne ser (siden, `/patch-notes.json` og Discord-udkastet). `store.mjs` læser og skriver dem; `../patchNotes.js` er kun modulet, der eksporterer `PATCHES` fra lageret, og må ikke ændres.
- `pending/`: ventende noter (#8346). En PR skriver sin patch note som ÉN ny fil her. Den rører ikke `released/` og giver intet versionsnummer, så to PR'er aldrig rører samme fil.

**Filnavn:** `pending/<issue>-<kort-slug>.json`, kun `a-z`, `0-9` og bindestreg, fx `pending/8069-planning-deadline.json`.

**Indhold:** samme felter som en udgivet note i `released/`, men uden `version` og `date`:

```json
{
  "changes": [
    {
      "category": "fixed",
      "audience": "player",
      "rollout": "live",
      "topic": "Calendar",
      "area": "races",
      "en": { "title": "Each race once in the calendar", "body": "..." },
      "da": { "title": "Hvert løb én gang i kalenderen", "body": "..." },
      "refs": [5841]
    }
  ]
}
```

En spillervendt change skal have `"area"` (en af `tactics`, `races`, `engine`, `training`, `development`, `market`, `academy`, `board`, `economy`, `interface`, `mobile`, `help`), så den nye patch notes-side kan gruppere ugen; `scripts/check-patch-notes-version.js` afviser et fragment uden gyldigt område. `highlight`, `image` og `replaces` er valgfri (`docs/PATCH_NOTES_RULES.md` §2b).

Reglerne for teksten står i `docs/PATCH_NOTES_RULES.md` (rollout, `flag` på beta-noter, tone). `scripts/check-patch-notes-version.js` validerer fragmentet i CI med de samme regler som en ny post. Lokalt: `node scripts/patch-notes-number.mjs check`.

**Nummer og dato:** merge-toget giver dem efter et verificeret tog (`scripts/merge-queue-closeout.mjs` kalder `scripts/patch-notes-number.mjs`). Ventende fragmenter bliver til hver sin nye fil `released/<version>.json` i merge-rækkefølge med dato = merge-dagen og slettes, som ét chore-commit på main. Gamle udgaver røres ikke. Køen venter derefter på main-CI og deploy-verifikation for netop det commit, før close-out er færdig.

**Synlighed:** ingen kode importerer `pending/`, så en ventende note vises ikke for spillerne, før den har fået sit nummer.

**Rette en udgivet note:** ret kun dens fil i `released/`, og skriv en selvstændig linje `[patch-history-correction:<version>] Reason: <issue og forklaring>` i commit-beskeden (`scripts/check-patch-notes-history.mjs`). Slet aldrig en udgivet fil.

Manuel fallback (fx hvis toget ikke kørte close-out): `node scripts/patch-notes-number.mjs plan --ref origin/main` viser planen, `node scripts/patch-notes-number.mjs push` udfører den på main (verificér så selv main-CI og deploy for den SHA, den melder som `PATCH-NOTES-SHA:`).
