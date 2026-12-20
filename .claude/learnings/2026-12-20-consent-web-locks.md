# Afslag i Web Locks-køen (#9582)

En fane kan lukke efter at have registreret sit afslag, før den får låsen.
En tidligere accept sprang fletningen over og slettede alle markører.
Selv en tidskontrol lige før sletning efterlod et vindue, fordi den anden
fane skriver markører uden for låsen.

Giv hvert afslag sin egen nøgle. Gem ved klikket, hvilke afslag valget
afløser, og ryd kun de nøgler efter en vellykket skrivning.
Prøverne i `logEvent.test.js` kører providerens handlers i separate
moduler med delt lager og lader den afvisende fane forsvinde fra køen.
