# Postmortem · 2026-12-26 · Sponsoraftale betalte for løb i en sæson, den ikke gjaldt for

## Hvad skete der?
Midt i sæsonskiftet blev der udbetalt resultat-bonus for den gamle sæsons løb efter en aftale, der først gælder fra den nye sæson. Beløbet blev også trukket fra den nye aftales loft.

## Root cause
`payRaceDaySponsorsToDate` valgte aftale ud fra `status = 'active'` alene. Skiftet fornyer aftalerne, mens den gamle sæson stadig er den aktive, så et tick imellem så den nye aftale. `activated_at` er tom efter et skifte og fangede det ikke.

## Fix
`backend/lib/sponsorRaceDayIncome.js`: aftalen vælges efter løbets sæson (`start_season` til `expires_after_season`), også når den er udløbet midt i skiftet. Loftet måles mod sæsonens egne posteringer, og gamle løb bruger ikke af det nye loft.

Samme rettelse lukker et følgehul: skiftet fornyer kun den holdliste, det henter ved start. Et hold, der valgte bagefter eller var frosset, stod med en udløbet aftale og ville nu få nul. `renewOutdatedSponsorContracts` kører før hver udbetaling, og `ensureSponsorForReturningTeam` ved optøning.

## Forhindret-fremover
En prøve genskaber forløbet: ny resultataftale på sidste dag, skiftet i gang, gammelt løb gjort op bagefter.

## Læring
`status` siger, hvad der gælder nu, ikke hvad der gjaldt for hændelsen. Penge for en hændelse skal slås op på hændelsens egen sæson.
Når en regel strammes, skal man også finde dem, der hidtil levede af den løse udgave.
