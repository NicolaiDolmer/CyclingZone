# Mit Hold og Økonomi viste tomme tal, når holdet ikke kunne læses

**Symptom:** "Din trup er tom" og 0 CZ$, når login ikke kunne fornyes, eller opslaget af holdet fejlede.

**Årsag:** Siderne tog kun `data` fra svaret og smed `error` væk. Et fejlet opslag lignede "intet hold", og siden tegnede sin tomme udgave.

**Rettelse:** `readViewerTeam` giver fejlen videre. Siderne viser den fælles fejlvisning med Prøv igen. Er login helt væk, sender `leaveIfSessionLost` til login.

**Forebyggelse:** `lost-session-team.spec.ts` prøver begge sider med et login, der ikke kan fornyes. Regel: tag altid `error` med, når `null` også kan være et rigtigt svar.

**Faldgrube i prøven:** Fejler alle holdopslag, overtager rammen siden, og før og efter ser ens ud. Prøv sidens eget opslag for sig.
