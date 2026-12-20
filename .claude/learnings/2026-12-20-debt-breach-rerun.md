# Gældsbrud talt to gange ved genkørsel af sæsonstarten (#9561, PR #9562)

**Fejl:** `processTeamSeasonPayroll` lagde 1 til `teams.debt_breach_streak`, hver gang gælden var over loftet. En genkørsel i samme sæson (cron eller efter et nedbrud) talte sæsonen igen, og tvangssalg kunne starte efter et enkelt brud.

**Rodårsag:** tælleren var ikke idempotent pr. sæson. Der fandtes ingen markør for, hvilken sæson der allerede var talt, og et gældsbrud efterlader ingen række pr. sæson, som tælleren kunne udledes af.

**Rettelse:** sæsonmarkøren `teams.debt_breach_season_id` skrives i samme UPDATE som tælleren og nulstilles sammen med den. Merget som f832a091b, og migrationen er efterprøvet i prod 20/12.

**Forebyggelse:** enhver tæller, der øges af en sæson- eller cron-kørsel, skal have en markør for den periode, den har talt, eller udledes af bogførte rækker. Bevis det med en PGlite-prøve, der kører samme sæson to gange (se `debtBreachRerun9561.pglite.test.js`).
