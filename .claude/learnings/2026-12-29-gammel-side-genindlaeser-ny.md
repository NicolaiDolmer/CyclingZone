# Den forladte side fik den nye til at genindlæse sig selv (#8419, #10001)

## Symptom
Åbnes planlægningen to gange i træk i Safari-motoren, genindlæste siden sig selv i 34 af 55 gennemløb på GitHub.

## Root cause
Den gamle sides kode kører videre et øjeblik efter skiftet. `window` i den kode er da den nye sides vindue, så `window.dispatchEvent(vite:preloadError)` landede hos den nye side. Den troede, at den selv manglede en fil. Vagterne spurgte kun, om siden selv var på vej væk, ikke hvem fejlen kom fra.

## Fix
`frontend/src/lib/pageOwner.ts`: den nye side ser bort fra fejl lavet af en anden sides kode. Den gamle side må hverken genindlæse eller bruge af de tre forsøg, når `window` ikke længere er dens eget (`chunkErrors.js`, `releaseWatch.js`).

## Forhindret-fremover
`10001-old-page-errors.spec.ts` bruger et rigtigt andet vindue i alle tre browsere og er rød uden rettelsen.

## Læring
Den første forklaring passede på filnavnene, men ikke på loggen. Log, hvilken side en fejl tilhører, før der bygges en rettelse.
