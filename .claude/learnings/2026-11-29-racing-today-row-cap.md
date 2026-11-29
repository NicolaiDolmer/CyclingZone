# Postmortem · 2026-11-29 · "Kører i dag"-opslaget ramte 1.000-rækkeloftet

## Hvad skete der?
Rækkeloft-alarmen fra #8806 fyrede første gang 29/11 05:17 (CYCLINGZONE-BM) på `GET /api/training/me`: et holds opslag i `race_entries` returnerede præcis 1.000 rækker. Svaret var dermed afkortet, så en rytter der kører løb i dag kunne mangle "kører i dag"-markeringen på træningssiden.

## Root cause
`loadRacingTodayByRider` (backend/lib/racingTodayLookup.js) læste holdets entries for HELE sæsonen (`.eq("team_id").in("rider_id", trup)`) og filtrerede først bagefter til dagens løb. Kommentaren antog "typisk < 30 rækker", men det er rækker pr. (rytter x løb): en fuld S6-kalender giver over 1.000.

## Fix
Dagens etape-vindue (`race_stage_schedule`) slås op først, og entries hentes kun for dagens løb (`.in("race_id", dagensLøb)`). Ingen etaper i dag = intet entries-opslag. Branch `fix/8797-racing-today-row-cap`.

## Forhindret-fremover
To regressionstests i `racingTodayLookup.test.js` låser at entries filtreres på `race_id` og springes over uden etaper i dag. Rækkeloft-alarmen (#8806) fangede den, som den skulle.

## Læring
En "pagination-safe"-kommentar skal regne på den rigtige kardinalitet: rækker pr. rytter x løb x sæson, ikke antal ryttere. Afgræns på den mest selektive dimension (dagens løb) før holdets.
