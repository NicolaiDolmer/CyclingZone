# Postmortem · 2026-12-26 · Sponsoraftale betalte for løb i en sæson, den ikke gjaldt for

## Hvad skete der?
Midt i sæsonskiftet blev der udbetalt resultat-bonus for den gamle sæsons løb efter en aftale, der først gælder fra den nye sæson. Beløbet blev også trukket fra den nye aftales loft.

## Root cause
`payRaceDaySponsorsToDate` valgte aftale ud fra `status = 'active'` alene. Skiftet fornyer aftalerne, mens den gamle sæson stadig er den aktive, så et tick imellem så den nye aftale. `activated_at` er tom efter et skifte og fangede det ikke.

## Fix
`backend/lib/sponsorRaceDayIncome.js`: aftalen vælges efter løbets sæson (`start_season` til `expires_after_season`), også når den er udløbet midt i skiftet. Loftet måles mod sæsonens egne posteringer, og gamle løb bruger ikke af det nye loft.

## Forhindret-fremover
En prøve genskaber forløbet: ny resultataftale på sidste dag, skiftet i gang, gammelt løb gjort op bagefter.

## Læring
`status` siger, hvad der gælder nu, ikke hvad der gjaldt for hændelsen. Penge for en hændelse skal slås op på hændelsens egen sæson.
