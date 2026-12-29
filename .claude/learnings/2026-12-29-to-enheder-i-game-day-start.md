# To enheder i races.game_day_start (#10021)

- **Hvad skete der:** en ekstra gruppe midt i sæsonen fik etapens løbsdagsnummer i `races.game_day_start`. Alle andre løb har kalenderdagen dér. Sæsonen talte derfor for mange løbsdage.
- **Hvorfor:** `game_day_start` og `race_stage_schedule.game_day` lyder ens, men tæller ikke det samme. Prøven for kopien brugte et løb, hvor de to tal var ens, og databasens kontrol krævede, at de var det.
- **Hvorfor det først kan ses senere:** tallet regnes forfra, når et løb slutter, så fejlen bliver synlig efter gruppen er åbnet.
- **Fremover:** en kopi af et løb arver feltet fra kilden. En prøve tæller sæsonens løbsdage før og efter kopien. Brug forskellige tal for de to enheder i testdata.
