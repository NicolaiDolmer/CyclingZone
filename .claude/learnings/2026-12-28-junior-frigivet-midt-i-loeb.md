# En junior, der blev frigivet mellem to etaper, forsvandt fra løbet (#9988)

**Hvad skete der?** Frigav en manager en junior midt i et etapeløb, forlod han holdet straks og manglede fra næste
etape. En senior i samme situation kører færdig (#8153). Hændelsen i ejerskabsloggen stod desuden som "system".

**Root cause:** Udskydelsen blev bygget på seniorruten. Ungdomsruten fik kun kontrollen for "venter allerede" (#9258),
og databasefunktionen afviste akademiryttere. To ruter til samme handling fik hver sin regel. Aktøren gik tabt, fordi
hændelsen skrives af en trigger, der ikke kunne se, hvem der frigav rytteren.

**Fix:** Ungdomsruterne bruger samme `releaseDeferContext8153` og `orderPendingRelease` som seniorruterne, og databasen
tager imod akademiryttere. Oprykningen lukkes ved bestillingen. Aktøren sendes med i transaktionen og nulstilles bagefter.

**Forhindret-fremover:** Prøven kører den rigtige rute mod de rigtige migrationer hele vejen fra bestilling til sidste
etape, også på PostgreSQL 17.

**Læring:** Når en regel lægges på én rute, så find søsterruten for ungdom og giv den samme regel i samme ombæring.
**Kendt rest:** Den gamle vej uden holdlås (kontakten slukket) skriver stadig "system" som aktør.
