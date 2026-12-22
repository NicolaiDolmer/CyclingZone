# Årsmødet regnede på en anden holdtype end resten af bestyrelsen (#9545)

**Symptom (fundet før tænding, ingen spiller ramt):** med `board_profile_abilities_9545` tændt ville bestyrelsens side og sæsonskiftet se holdets evner, mens nyt fokus på årsmødet og et nyt holds første mandat stadig så ryttere uden gamle tal som nuller. Samme hold kunne få to forskellige holdtyper og dermed forskellige mål.

**Rodårsag:** kontakten blev sat på de steder, der brugte den fælles kolonneliste (`BOARD_IDENTITY_RIDER_SELECT`). To indlæsere brugte `select("*")` og stod derfor ikke i søgningen: `boardMandateMeeting.loadMeetingContext` og `boardMandateEngine.loadTeamFormationContext`. `select("*")` ligner "alt er med", men evnerne ligger i en anden tabel.

**Samme sted, ældre fejl:** årsmødets anmodninger fik holdet uden ryttere. Bestyrelsen svarede derfor ud fra en tom trup og kunne afvise med "truppen er for tynd" over for et fuldt hold. Den uafhængige kontrol og målingen fandt den; søgningen efter rytterforespørgsler kunne ikke, for forespørgslen var der, men resultatet blev ikke sendt videre.

**Rettelse:** begge spørger nu kontakten. Slukket er forespørgslen præcis `*` som før. Tændt får anmodningerne rytterne med, og årsmødet stopper med en fejl, hvis rytterne ikke kan hentes, i stedet for at gemme mål for et tomt hold.

**Forebyggelse:** `backend/lib/boardProfileAbilities9545.paths.test.js` kører samme hold gennem alle fire veje og kræver samme holdtype, tændt og slukket. En vagt i samme fil fejler, hvis bestyrelseskode igen henter ryttere med et rent `select("*")`.

**Læring:** når en kontakt skifter datakilde, søg efter forbrugeren (`deriveTeamIdentityProfile`, `generateBoardGoals`) og følg hver kalder tilbage til dens forespørgsel. Søg ikke kun efter den fælles kolonneliste.
