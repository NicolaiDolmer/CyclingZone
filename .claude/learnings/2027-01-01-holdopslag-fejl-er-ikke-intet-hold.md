# Et holdopslag, der fejlede, blev læst som "intet hold"

**Symptom:** Kan spillerens eget hold ikke læses, fx fordi login er udløbet, viser siden formularen til at oprette et hold.

**Årsag:** `TeamReadyGate`, `Layout` og `readTeamSetupProgress` så kun på `data` og smed `error` væk. Supabase kaster ikke ved fejl, så `data: null` betyder enten "ingen række" eller "ved ikke". Er login slettet i browseren, mens siden er åben, sender klienten desuden intet signal, og siderne stod tomme.

**Rettelse:** `readOwnTeam` prøver igen, til der er et svar. `leaveIfSessionLost` sender til login, når login er væk, men ikke når det bare ikke kan fornyes lige nu.

**Læring:** Før en manglende række får en følge for spilleren, skal `error` være læst. Prøver skal dække både "ingen række" og "intet svar".
