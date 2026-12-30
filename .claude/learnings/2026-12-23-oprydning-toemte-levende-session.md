# Oprydningen tømte en mappe, som en session arbejdede i (22/12, #8331)

**Hvad skete der:** Visionssessionen startede 22/12 kl. 14.48 i sit eget worktree `sweet-bose-2b966e`. Kl. 15.17.55 blev worktreet arkiveret og tømt, mens sessionen var i live. Skallen blev liggende, fordi Windows ikke sletter en mappe, der er i brug, og alle senere sessioner meldte derfor "blokeret af OneDrive-lock".

**Årsag:** `cycling-manager-cleanup.sh` fjerner flettede `claude/*`-worktrees efter 30 minutters stilhed. En ny gren uden egne commits ligger på main og tæller som flettet, og mappens dato ændres kun ved ændringer i roden. Ingen spurgte, om en session brugte mappen. Tidspunkt, arkiv og regel passer sammen; selve hook-kørslen er ikke logført. Trin 2b havde samme hul og slettede desuden uden arkiv (brud på regel 38).

**Rettelse:** `Remove-WorktreeSafely` og den nye `Remove-OrphanDirSafely` nægter, når en levende session har arbejdsmappe i mappen (`~/.claude/sessions/<pid>.json`). Mapper uden `.git` arkiveres og kontrolleres før sletning, og ved tvivl røres de ikke.

**Læring:**
- "Flettet" og "stille i 30 min" beviser ikke, at en mappe er ledig. Spørg den kilde, der kender de levende sessioner.
- Værnet hører til i den fælles fjernelsesfunktion, ikke i hvert script.
- En besked, der gætter på årsagen ("OneDrive-lock"), skjulte fejlen i et døgn.
