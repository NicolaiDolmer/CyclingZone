# Postmortem · 2026-12-16 · Entry-sweepet troede et startet løb var ustartet (CYCLINGZONE-32, 3. regression)

## Hvad skete der?
Sentry CYCLINGZONE-32 "entry-generator sweep: N failed units" kom igen 10/12 (26 enheder) og 13/12 (19 enheder), efter rettelserne i #5693 og #5860. Hver fejl var databasens rider-day-vagt, der afviste at sætte en rytter ind i et endagsløb, mens han kørte et etapeløb. Ingen spiller mistede noget: vagten afviste alt, og etapeløbene kørte med fuldt felt.

## Root cause
Sweepets læsninger er ikke ét øjebliksbillede. `races` læses først (her afgøres `startedRaceIds` ud fra `stages_completed > 0`), `race_day_participation` 10 til 40 sekunder senere. Processen startede 9/12 kl. 03:10:58 UTC, så timesweepet landede 59 sekunder efter hver løbsstart (:10:00), midt i bogføringen af etape 1. To af seks puljer var ikke bogført ved `races`-læsningen, men deres kørte løbsdag stod der ved participation-læsningen. Participation låser altid (#5860), også mod rytterens eget løb når det tros ustartet. Resultat: etapeløbet fik 0 ledige ryttere, rytterne blev givet til et endagsløb midt i spændet, batchen blev afvist (`sweep_race_lineup_frozen`), og fallbacken (#7389) fjernede kun det frosne løbs enhed, ikke søster-enhedens insert.

## Fix
`backend/lib/raceEntryGenerator.js` (Refs #9411):
1. Et løb med en kørt løbsdag i `race_day_participation` lægges i `startedRaceIds`, uanset `races`-læsningen.
2. En enhed, som rider-day-vagten afviser, planlægges om én gang med friske data (`replanned_units`), og et frosset løbs planlagte picks låser ikke længere søster-enheder; dets DB-rækker gør.
3. `backend/cron.js`: sweep-loglinjen viser "planlagt om".

## Forhindret-fremover
To regressionstests i `raceEntryGenerator.test.js` ("CYCLINGZONE-32: ..."), der fejlede med den præcise prod-fejl før rettelsen: én for den forældede læsning, én for et løb der fryser mellem læsning og skrivning. Fejler en omplanlægning igen, alarmerer Sentry som før.

## Læring
To læsninger af samme sandhed på forskellige tidspunkter er to sandheder. Når en ny læsning tilføjes som sikkerhed (#5860), skal den også bruges til at rette den ældre læsnings konklusion, ellers modsiger de hinanden i netop det vindue, hvor tilstanden skifter. Og: "N sekunder efter et fast klokkeslæt" er ikke tilfældigt, når et interval starter ved process-boot; tjek boot-tidspunktet før race-teorier om samtidige kørsler.
