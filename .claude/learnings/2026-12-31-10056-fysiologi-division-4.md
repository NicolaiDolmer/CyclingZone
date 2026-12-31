# Lange id-lister i ét opslag: fysiologi for division 4 (#10056, CYCLINGZONE-CC) og hele klassen (#10080)

**Symptom:** `GET /api/physiology/division-benchmark` svarede 500 efter ca. 25 sekunder med "fetch failed". Spilleren så fysiologi-fanen uden sammenligning.

**Rodårsag:** ruten sendte alle divisionens hold-id'er i ét `.in("team_id", ...)`. PostgREST sender adressen tilbage i `Content-Location`, og Node afviser svar med over ca. 16 KB headere (`UND_ERR_HEADERS_OVERFLOW`). Grænsen er ca. 400 id'er, og division 4 var over den. De 25 sekunder var gentagne forsøg på et kald, der aldrig kan lykkes.

**Samme fejl lå på vej andre steder (#10080):** alle opslag på samtlige managerhold eller managere vokser mod samme grænse. De vigtigste var løn og sæsonslut (`loadHumanSeasonEndTeams`), som ville stoppe helt. Dertil bestyrelsens weekend, halvsæson og automatiske accept, resuméerne på mail og Discord, ejerskabs-vagten, push og nogle admin-sider. Flere delte allerede op, men i bidder på 400, 500 eller 1000, altså på eller over grænsen.

**Rettelse:** listerne deles op i bidder på 100. Trupper bruger `readRidersOnTeams`. Øvrige nye opslag bruger `readAllIn` (`backend/lib/readAll.ts`); steder, der allerede brugte `fetchAllRows`, bruger `fetchAllRowsChunkedIn`. Regler og beløb er uændrede: gammel og ny kode gav samme skrivninger for løn og sæsonslut på samme syntetiske data.

**Fælde i selve rettelsen:** den første udgave læste også trupperne i bidder af hold. Skifter en rytter hold mellem to bidder, tælles han to gange eller slet ikke, og så er lønnen forkert. Trupper læses derfor side for side efter rytter-id uden hold-id'er i adressen (`backend/lib/readRidersOnTeams.ts`), og holdene vælges bagefter i koden. Bestyrelser og lån skifter aldrig hold og må gerne deles op. Bytter to hold ryttere mellem to sider, passer trupperne stadig ikke sammen (det var også sådan før, så snart de fyldte mere end én side). Løn og sæsonslut læser derfor holdene igen bagefter, prøver forfra ved forskel og stopper efter fem forsøg i stedet for at regne videre.

**Bevidst ikke rettet:** `.update()` og `.delete()` med lange lister. Opdelte skrivninger er ikke atomare: fejler bid 3, er bid 1 og 2 allerede skrevet. De kræver en beslutning pr. sted. Undtaget er sletningen af de første bestyrelsesrækker (`boardSequentialNegotiation.js`, kun ved en ny start af spillet): den tåler at blive kørt igen og er delt op.

**Lære:**
- "fetch failed" efter 20-25 sekunder på et kald med mange id'er er først og fremmest en for lang adresse, ikke et udfald på forbindelsen.
- Del kun op efter noget, der ikke ændrer sig, mens der læses. En rytters id er fast, hans hold er ikke.
- Sidedeling (`.range`) hjælper ikke: den deler svaret op, ikke adressen.
- En bidstørrelse valgt efter rækkeloftet på 1000 er for stor til adressen. Brug 100.
- En efterlignet Supabase-klient kan ikke se fejlen. Prøverne bruger den rigtige klient mod en lokal server, der sender adressen tilbage (`backend/lib/testUtils/echoPostgrest.js`).
- Opslag, der sluger fejlen, skjuler den: automatisk accept ville stille have givet alle den korte frist.
- En liste, der var kort, da koden blev skrevet, vokser med spillet. Alt, der vokser med antal hold, ryttere eller løb, skal deles op fra start.
