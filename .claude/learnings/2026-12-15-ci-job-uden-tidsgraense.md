# CI-job uden tidsgrænse stoppede merge-køen i over 4 timer (#9384)

**Hvad skete der:** `build-determinism-two-builds` hang på main 15/12 (run 49543950451). Merge-køen kræver grøn main-CI, så fire godkendte PR'er ventede. STALL-advarslen kom efter 45 min, men kun i digest-issuet #9056.

**Årsag:** Jobbet havde ingen `timeout-minutes`, så GitHubs standard på 6 timer gjaldt. Trinnets arbejde var færdigt efter ca. 2 sekunder, men Node-processen sluttede ikke. Hvorfor er ikke bevist.

**Rettelse:** 20 minutters grænse på jobbet (#9385).

**Lær af det:**
- Et job, som merge-køen venter på, skal have en tidsgrænse.
- Sig ikke "toget klarer det selv" uden at læse, om main-CI faktisk bevæger sig. Dirigenten opdagede hænget, da ejeren spurgte, ikke da advarslen kom.
