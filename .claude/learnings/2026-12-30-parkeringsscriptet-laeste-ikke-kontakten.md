# Scriptet, der tager hold ud, læste ikke kontakten (#7136)

**Hvad skete der?** `parkInactiveTeams.mjs --apply` kunne tage hold ud og opsige ansatte, selv om tilmeldingen til næste
sæson var slukket. Det blev fundet ved en læsning. Scriptet har ikke været kørt sådan.

**Root cause:** Sæsonskiftet læser `season_signup_enabled`, før det kalder den fælles kode. Scriptet kalder samme kode
direkte og sprang derfor kontakten over.

**Fix:** `--apply` stopper med en klar besked, før noget læses eller skrives, når kontakten ikke er `on`.

**Forhindret-fremover:** En prøve kører det rigtige script mod en lokal server og kræver nul skrivninger, når kontakten er
slukket, på beta eller mangler.

**Læring:** Ligger en kontakt hos kalderen, skal hver ny indgang til den samme kode også læse den.
