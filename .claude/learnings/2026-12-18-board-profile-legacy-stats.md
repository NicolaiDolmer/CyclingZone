# 2026-12-18 · Bestyrelsens holdprofil læste de gamle stat-tal (#9545)

**Rodårsag:** `normalizeBoardRider` og `calculateTeamSpecializationScores` læste `stat_*` med `NULL → 0`. Evne-modellen (1-99, `rider_derived_abilities`) afløste `stat_*`, men bestyrelsen blev aldrig flyttet. Ryttere født med de nye evner har ingen `stat_*`, så over halvdelen af rytterne talte som nul, og sæsonskiftet satte mål ud fra den profil. `#5269`'s grep-bevis (riderBirthPriors.test.js) tjekkede kun, at stien ikke kastede eller gav NaN, ikke at tallet var rigtigt.

**Rettelse:** kontakten `board_profile_abilities_9545` joiner evnerne under aliaset `board_abilities` i alle bestyrelsens rytterforespørgsler og regner dem tilbage til den gamle skala (omvendt af afledningen). Aliaset findes kun tændt, så de rene funktioner afgør kilden ud fra data, og slukket er bit-identisk.

**Læring:** når en datamodel afløses, skal en prøve for hver forbruger påstå et *korrekt* tal for en rytter uden de gamle felter, ikke kun "ingen crash". "Tolererer NULL" er ikke det samme som "læser den nye kilde".
