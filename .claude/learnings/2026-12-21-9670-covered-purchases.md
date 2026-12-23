# #9670 · Køb med fri dækning

Et generelt gældstjek i handelsruter og auktionens første bud tilsidesatte
dækningskontrollen. Kontoens egen spærring skal fortsat håndhæves i databasen.
Prøv både første bud og betaling efter sæsonstart i en rigtig database.
Afprøv også det afbrudte forløb mellem gemt nødlånshistorik og indbakkebesked.
Skift kun version mellem afsluttede sæsonkørsler som beskrevet i #9566.

Samme markering lukkede også for nye salgsopslag, selv om et salg er vejen ud af gælden.
Ejeren åbnede dem 23/12. En rute med sin egen liste af hjælpefunktioner i prøven
(marketCommitment6181.routes) skal have hver ny hjælpefunktion med.

En rute, der bliver åbnet, skal have sine beskeder rettet i samme PR: tre beskeder og en fejl
sagde stadig, at handel var lukket. Søg efter reglens ord i alle fem sprog, før PR'en er færdig.
Byg også serverens kopi igen (`scripts/build-backend-locales.mjs`), ellers sender den de gamle tekster.
