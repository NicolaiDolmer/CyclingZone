# Databasen stod stille i tre minutter lige efter et tungt opslag fra os (31/12)

**Symptom:** kl. 14.48-14.51 fejlede kald til databasen, og spillet svarede ikke. Postgres startede selv igen kl. 14.51.06 efter et hårdt stop. Ingen løb hang, og løbene kl. 15 startede.

**Sandsynlig årsag (ikke bevist):** en hjælper startede kl. 14.47.21 et opslag, der læste hele `training_rider_ticks` på 4 GB på tværs af alle sæsoner og kaldte en funktion pr. række. Trafikken var normal minuttet før. Loggen viser ingen direkte årsag.

**Hvorfor det kunne ske:** opslag fra Claude må som standard køre i 2 minutter, og intet krævede en kortere grænse. Hjælperen satte først en grænse, efter at databasen havde været nede.

**Forebyggelse:** `scripts/hooks/guard-prod-sql-timeout.mjs` afviser `execute_sql`, der ikke selv sætter en grænse på højst 15 sekunder. Den gælder også hjælpere.

**Læring:** en læsning er ikke gratis. Kør `EXPLAIN` først, og afgræns store tabeller til én sæson.
