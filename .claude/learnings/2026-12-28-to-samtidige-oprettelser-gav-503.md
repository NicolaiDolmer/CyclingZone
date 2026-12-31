# Nyt hold: det andet samtidige kald fik 503, selv om holdet blev oprettet (#9920)

**Hvad skete der?** `PUT /api/teams/my` svarede 503 og lidt efter 201 til samme klient. Holdet blev oprettet, men
fejlen var tavs: hverken log eller Sentry sagde hvorfor.

**Root cause:** Et nyt hold gøres færdigt under en reservation i databasen (#9307), så to kald aldrig tildeler to
starttrupper. Det kald, der mødte en optaget reservation (`busy`), blev afvist med det samme i stedet for at vente på
det kald, der allerede var i gang. Den gamle prøve låste netop det 503 fast. At det var `busy` og ikke en lukkende
sæson, er udledt af koden og rækkefølgen 503 og derefter 201; loggen kunne ikke bekræfte det.

**Fix:** Det andet kald spørger igen hvert sekund i op til 30 sekunder og svarer med det færdige hold (200). Giver det
første kald op, overtager det ventende kald arbejdet. Først efter loftet svares 503. Begge veje til 503 logger nu en
årsag (`bootstrap_busy` / `season_closing`) uden bruger, hold eller navn.

**Forhindret-fremover:** Prøver med to samtidige kald, både mod en efterligning og mod den rigtige SQL-reservation,
og prøver der kræver årsagen i loggen og ingen persondata.

**Læring:** "Optaget" er ikke en fejl for den, der ejer arbejdet. Vent på resultatet, og lad aldrig en afvisning være tavs.
