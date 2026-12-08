# Dato-loftets log blev gentaget efter deploy (#9240)

Datoafslutningen genindlæser spænd for tidligere datoer, også når holdenes arbejde
er afregnet. Loggen over løbsdage uden etape brugte den seneste nøgle i processen,
så to forskellige datoer kunne fortrænge hinanden. En deploy nulstillede også
nøglen. Logniveauet fik de forventede spring til at ligne fejl.

Databasen registrerer nu seniorspring én gang pr. dato og indhold. P1 viste forkert
logniveau og ungdomsrækker før rettelsen. P13 driver sweepen over afregnede datoer
med PGlite og simulerer genstart uden at nulstille databasens registreringer.
Etapespring standser fortsat datoafslutningen, og P2 viser den fælles Sentry-drossling.

Juniorløbet i #9231 var allerede aflyst efter ejerens godkendelse. P14b fastholder
ejerstyret afstemning af 4/12 og 5/12, og P15 dækker kvitteringer og løbsbelastning
fra datoens åbning til afslutning.
