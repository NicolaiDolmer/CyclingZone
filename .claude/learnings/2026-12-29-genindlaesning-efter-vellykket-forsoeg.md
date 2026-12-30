# Siden blev genindlæst, selv om filen var hentet (#10001)

- **Hvad skete der:** fejlede en kodefil et øjeblik, hentede appen den selv igen. Siden blev alligevel genindlæst lidt efter, også når det nye forsøg lykkedes.
- **Hvorfor:** to lag reagerede på samme fejl uden at kende hinanden. `chunkErrors.js` bestilte genindlæsningen ved fejlen, og `lazyWithRetry.js` havde ingen måde at afbestille den på. Hvert lag havde egne prøver, men ingen prøve kørte dem sammen.
- **Rettelsen:** det nye forsøg melder sit udfald på selve fejlobjektet. Genindlæsningen venter på udfaldet, højst 15 sekunder, og sker kun, hvis forsøget fejler.
- **Fremover:** når to lag reparerer samme fejl, skal en prøve gå gennem begge. Fejlen selv er nøglen, ikke "der er noget i gang", ellers svarer én fil for en anden.
