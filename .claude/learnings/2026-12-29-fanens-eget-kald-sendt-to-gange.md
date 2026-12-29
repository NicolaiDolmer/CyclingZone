# En synlig fane sendte sit eget indbakkekald to gange (Refs #9369)

**Symptom:** `9369-many-tabs.spec.ts` fejlede på mobile-webkit i CI med 5-6 kald til `/api/inbox/pending` på fire faner.

**Årsag:** Rytterprofilen og rammen omkring siden bruger begge `useActionSummary`. De startede samtidig, og det andet
kald ventede på det første gennem låsen, der er lavet til andre faner. En synlig fane venter højst 0,3 sekund på låsen.
Svarede serveren langsommere, hentede fanen selv én gang til. Det ramte alle browsere, ikke kun iPhone.

**Hvorfor prøven ikke fangede det fra starten:** prøvens svar kommer med det samme, så grænsen blev kun ramt på en
langsom maskine. En ventetid i koden skal have en prøve med et svar, der er langsommere end ventetiden.

**Rettelse:** Fanen husker sit eget kald undervejs og venter på det. Grænsen på 0,3 sekund gælder kun andre faner. På sit eget
kald venter fanen højst 3 sekunder og henter så selv, for `apiFetch` har ingen tidsgrænse, og et kald kan hænge. Et kald,
der startede før en handling, bruges stadig ikke bagefter.

**Kendt grænse:** Kommer en side senere frem end rammen (fx Overblik på et langsomt net), henter den stadig selv et nyt svar.
Det gjorde den også før #9998, og det er med vilje: tallet skal være hentet efter spillerens seneste handling.
