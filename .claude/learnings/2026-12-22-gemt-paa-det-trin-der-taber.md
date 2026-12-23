# "Gemt" på det trin, der altid taber (#9173, #8026)

**Symptom:** En rytter med eget program. Spilleren trykker Hvile på I dag, siden siger "Gemt", og rytteren træner programmet alligevel.

**Rodårsag:** Trykket blev gemt som rytterens faste valg. Motoren spørger først dagens valg, så programmet og til sidst det faste valg, så trykket lå altid nederst. Det eneste trin, der vinder for én dag (`training_day_overrides`), afviste i dag og havde ikke plads til Let, Mellem og Hård.

**Hvorfor det ikke blev set:** De gamle prøver af I dag så på, hvad siden sendte. Ingen af dem trænede rytteren bagefter. Rækken viste det, der var gemt, ikke det, der bliver trænet. Og prøvesiden svarede "ok" uden at gemme noget, så dér lignede fejlen en mangel ved prøvesiden.

**Rettelse:** Har rytteren eget program, gemmes trykket som dagens valg. Rækken viser dagens valg og siger, hvis et løb, en skade eller træthedsgrænsen tager det.

**Forebyggelse:**
- `trainingDayOverride9173.pglite.test.js` trykker, træner med den rigtige motor og læser kvitteringen. Et nyt sted at gemme et træningsvalg skal have en prøve, der går hele den vej.
- Spørg ved hver knap: hvilket trin i rækkefølgen skriver den til, og kan et andet trin slå det i dag?
- "Gemt" må kun stå, når valget gælder. Vis det, motoren vil gøre, ikke det, der ligger i tabellen.
- Et ord, der bygger på motorens tal, sammenlignes med motoren selv. "Høj skaderisiko" blev regnet af dagens hårdeste pas, men motoren tager gennemsnittet af de fem felter. `backend/lib/handheldCopyGuards.test.js` prøver nu alle blandinger af pas mod motoren.
- En prøve af siden må ikke hente serverkode, der selv henter en pakke. Sidens job i CI har ikke serverens pakker, så typetjekket blev rødt dér, mens alt var grønt på egen maskine. Prøver, der sammenligner siden med motoren, hører til i `backend/lib/handheldCopyGuards.test.js`.
- En prøveside skal svare som serveren. Et tomt "ok" skjuler netop den slags fejl.
