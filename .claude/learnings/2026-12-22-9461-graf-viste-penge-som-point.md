# Grafen hed "pointudvikling", men viste præmiepenge (#9461)

**Symptom:** Sæsonsidens graf passede ikke med pointene i stillingen, og navnene under den lå oven i hinanden.

**Rodårsag:** `get_season_recap` leverede kun præmier pr. løb, og siden brugte dem som point. Præmierne lå desuden på rytterens nuværende hold (`riders.team_id`), så køb og salg flyttede gamle beløb mellem hold. Prøverne sammenlignede ny kode med den gamle, som havde samme fejl.

**Rettelse:** point og præmier samles på `race_results.team_id`. Kurven bygges i `buildTeamPointSeries` af de løb, holdet har resultater i.

**Fundet af uafhængig kontrol:** første udgave tog navnet på "sidste løb" fra hele kalenderen, så et kommende løb eller en anden puljes løb kunne stå der.

**Regel:**
- Et tal, der også findes et andet sted i spillet, afstemmes mod det sted, før det vises. Her: sidste punkt = `season_standings.total_points`.
- Historiske tal lægges på holdet fra resultatet, aldrig på rytterens nuværende hold.
- En paritetsprøve mod gammel kode beviser kun, at fejlen er bevaret.
