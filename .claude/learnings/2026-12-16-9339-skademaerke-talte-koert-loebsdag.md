# Postmortem · 2026-12-16 · Skademærket talte den kørte løbsdag med (#9339)

## Hvad skete der?
Mærket "Skadet: N løbsdage tilbage" viste én dag for meget. En rytter, der var rask fra næste løbsdag, stod stadig med 1 dag tilbage.

## Root cause
`injuryRaceDaysLeft({ endGameDay, currentGameDay })` tæller den indeværende løbsdag med. Motoren (`dailyTrainingEngine.js`) og løbet (`raceRunner.js`) skriver feltet lige EFTER løbsdagen er afgjort, men sendte den kørte løbsdag ind som den indeværende. Testene havde låst det forkerte tal fast som forventet.

## Fix
`injuryRaceDaysAfterRun({ endGameDay, lastRunGameDay })` i `backend/lib/injuryRaceDays.js` tæller fra næste løbsdag, og begge skrivesteder bruger den. Skadens længde, `injured_until` og startberettigelsen er uændret. Syv frosne facit-filer er regenereret, fordi feltet indgår i dem.

## Forhindret-fremover
Grænsetest i `backend/lib/dailyTrainingEngine.test.js`: slut-løbsdag 12, 13 og 15 efter kørt løbsdag 12 giver 0, 1 og 3. Den fejler med den gamle formel. `injuryRaceDays.test.js` sammenligner tallet med `isInjuredOnRaceDay` dag for dag.

Motorbeviset `backend/lib/trainingInjuryBadge9339.engine.test.js` kører den ægte motor over tre datoer i PGlite og kræver, at mærket er lig de løbsdage, motoren bagefter lader rytteren hvile.

## Læring
Et felt, der hedder "tilbage", skal have skrevet ned, om den aktuelle enhed er kørt eller ej. Test grænsen (sidste dag kørt = 0), ikke kun et tal midt i forløbet, og sammenlign med den regel, spillet faktisk håndhæver.
