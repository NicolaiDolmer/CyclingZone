# Postmortem · 2026-11-30 · S6: seks løbsdage på en dato, træningen kræver fem

## Hvad skete der?
På sæson 6's første dato fejlede træningen for alle menneskehold: både aftenens sweep og "Træn nu" (Sentry CYCLINGZONE-BQ). Dato-registreringen afviste datoens spænd, så ingen rytter fik sin træningsdag.

## Root cause
S6's kalender har flere løbsdage end datoer gange dato-kontrakten, så de første datoer bærer én løbsdag for meget. Træningens dato-model er bygget på en fast kontrakt (præcis `TRAINING_RACE_DAY_CONFIG.raceDaysPerDate` løbsdage pr. dato): `register_training_date_work` afviser ethvert andet antal, og commit-/depart-/quarantine-RPC'erne og motoren bygger på det samme. `gameDaySpansByDivision` gav datoen hele spændet (hullet foran + dagens løbsdage) og havde kun et ops-loft for efterslæb, som ligger over kontrakten. Uoverensstemmelsen mellem kalenderens fordeling og dato-kontrakten var kendt fra kalender-auditten, men intet håndhævede kontrakten der, hvor spændet bygges: ingen vagt, ingen test, ingen alarm før sweepen ramte RPC'en.

## Fix
Ejer-beslutning 30/11 (design A): `gameDaySpansByDivision` (backend/lib/trainingDayCloseTrigger.js), den fælles kilde for sweep, "Træn nu" og prognosen, giver højst `MAX_TRAINING_DAYS_PER_DATE` træningsdage pr. dato. Er spændet længere, springes datoens første løbsdag(e) over og de seneste beholdes (`perDateSkippedGameDays`). Har en løbsdag, der skulle springes over, en etape for divisionen, kastes `TrainingDateSpanError`, som kalderens Sentry-capture fanger (aldrig et tavst drop). Forlængelsen på sidste løbsdato tæller under samme loft. Ingen migration, ingen RPC-ændring.

## Forhindret-fremover
- Kontrakten håndhæves nu der, hvor spændet bygges, med samme konstant som træningens løbsdage pr. dato.
- Tests: dato med én løbsdag for meget giver de seneste, en dato der passer er uændret, en løbsdag med etape fejler højt, sweepens og knappens læsere giver samme spænd (PGlite-oracle), brodatoer (#7282) uændrede, og intet default-spænd kommer over kontrakten.
- Forslag (ikke i denne PR): en kalender-gate ved sæsonopbygning, der advarer, når datoernes løbsdage ikke passer til dato-kontrakten, så næste sæson ses før første aften.

## Læring
Når to dele af systemet har hver sin sandhed om "hvor mange løbsdage pr. dato" (kalender-pakkeren og træningens dato-kontrakt), skal kontrakten håndhæves i den fælles kilde, ikke kun i databasen. Et kendt fund fra en audit uden en vagt i koden er en åben fejl, ikke en lukket.
