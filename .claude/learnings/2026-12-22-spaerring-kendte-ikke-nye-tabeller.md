# Postmortem · 2026-12-22 · Kalenderens spærring kendte ikke tre nye tabeller

## Hvad skete der?
`--replace-existing` sletter en sæsons løb og bygger dem forfra. Spærringen, der skal stoppe, hvis der er spillerdata, talte ikke `race_tactics_stage_state`, `race_stage_engine_inputs` og `user_spoiler_races_7859`. Alle tre slettes automatisk med løbet. Fundet ved gennemgang af #9763; ingen kendt skade.

## Root cause
Listen i `seasonCalendarGate.js` blev krydstjekket mod `schema-snapshot.json`. Snapshottet var fra før de tre tabeller, så krydstjekket var grønt på et forældet grundlag.

## Fix
De tre tabeller er i listen og i snapshottet. Seks prøver viser, at én række eller en fejlet optælling i hver stopper uden en skrivning.

## Forhindret-fremover
Krydstjekket læser nu også migrationerne direkte. En ny tabel med en henvisning til `races(id)` gør prøven rød i den PR, der opretter den.

## Læring
Et krydstjek er kun så friskt som sin kilde. Vælg en kilde, der ændres i samme PR som det, den skal fange.
