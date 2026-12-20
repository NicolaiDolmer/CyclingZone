# get_season_recap læste alle sæsoners resultater (#9056)

**Symptom:** Databasevagten advarede om `get_season_recap()` (3.925 ms i snit, største kald 7.967 ms tæt på 8 s-loftet for authenticated). Spillerne kalder den fra sæsonafslutningssiden.

**Rodårsag:** I `team_race_prize` (JOIN race_results + riders + races + teams, filter på `r.season_id`) valgte planneren at starte i menneskeholdenes ryttere og hente ALLE deres `race_results` via `idx_race_results_rider_id`, i alle sæsoner, før sæsonfilteret. Med 3,5 mio. resultatrækker gav det ca. 1,6 mio. bufferlæsninger pr. kald, og tallet vokser med hver sæson. Planneren gættede på 2 mio. rækker fra den side og valgte alligevel nested loop, fordi sæson-join'et blev estimeret skævt.

**Rettelse:** `rr.race_id = ANY (ARRAY(SELECT id FROM races WHERE season_id = ... AND squad = 'senior'))`. InitPlan'en tvinger læsning pr. løb (bitmap på race_id). Samme semantik, fordi `races.id` er unik. 1.968 ms -> 415 ms, 27.600 buffere. Intet nyt indeks.

**Læring:** Når en aggregat-RPC filtrerer en stor faktatabel via en lille dimension (sæson -> løb), så tjek i EXPLAIN, at den starter i dimensionen. `shared_blks_hit / calls` i `pg_stat_statements` afslører det hurtigt: over 100.000 buffere pr. kald for et svar på få tusind rækker er et tegn på, at planen starter i den forkerte ende.
