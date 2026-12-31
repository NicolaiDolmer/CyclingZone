# Bestyrelsens frist var kortere end lovet midt i sæsonen (#9954)

**Hvad skete der?** Får et hold sit forslag midt i en sæson, viste siden 5 dage, mens beskeden kunne love 10. Blev
spilleren væk, kunne bestyrelsen skrive under før den lovede dag.

**Root cause:** Fristen havde to kilder. Oprettelsen gemte altid den korte, fordi den ikke kendte managerens seneste
besøg. Beskeden og underskriften regnede den ud igen ved hver kørsel.

**Fix:** Oprettelsen slår seneste besøg op. Cronen gemmer den lange frist, før den sender en besked, der lover den.

**Forhindret-fremover:** Prøver kræver, at beskeden og den gemte frist er ens, og at forslaget står åbent til den lovede
dag, også når spilleren bliver væk.

**Læring:** Et løfte til spilleren skal gemmes, før det sendes, ikke regnes ud igen.
