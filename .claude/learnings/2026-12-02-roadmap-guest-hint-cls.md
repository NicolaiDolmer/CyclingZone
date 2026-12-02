# 02-12-2026 · Roadmap flyttede søgning og faner ved load

**Hændelse.** Anonyme Chromium-loads viste, at søgningen og fanerne rykkede 36 px ned, når roadmaplisten blev klar. Login-hintet lå over begge og afventede listen, selv om App allerede havde afklaret, om der var en session.

**Rettelse.** Roadmap reserverer pladsen til det eksisterende oversatte hint fra første indholdsvisning for gæster. Hintet vises fortsat, når listen er klar. App afklarer sessionstilstanden før ruten tegner indhold. Roadmapens validerede brugeropslag styrer stadig stemmer og fejlmeldinger.

**Regressionsprøve.** Hold listens første svar tilbage, og sammenlign søgningens og fanernes placering før og efter i dansk og engelsk. Kontrollér også, at login-hintet er skjult for indloggede. Samtykkebjælkens separate mobile layoutskift er dokumenteret i #5177.
