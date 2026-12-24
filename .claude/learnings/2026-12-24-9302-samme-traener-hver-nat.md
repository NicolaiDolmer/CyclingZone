# To lige gode trænere: træningen valgte den, databasen svarede med først (#9302)

**Symptom:** Generalprøven G8 sammenligner to ens nætter. Karakter og evner afveg for nogle ryttere, mens form og skader var ens.

**Rodårsag:** `loadTrainingStaffContext` valgte den stærkeste træner med `reduce(... > ...)`. Ved samme samlede niveau vandt den første række, og opslaget har ingen `ORDER BY`. `team_staff` har to delvise indekser på (team_id, role), et med plads og et med navn. Databasen vælger selv vejen, og svaret følger den. Vist lokalt i Postgres 17: samme rækker kom i modsat rækkefølge før og efter `ANALYZE`. En frisk kopi mangler statistikken i starten, så skiftet kan ske midt i en prøve. Klubsiden brugte allerede `primaryStaff` (#6238) med fast regel ved lige niveau; træningen fik den aldrig.

**Fix:** Træningen bruger `primaryStaff`: højeste niveau, så laveste plads, så id.

**Bevist / ikke bevist:** Fejlen i koden er bevist, og det samme er databasens skift på opdigtede data. At netop den gav bruddene i G8, er sandsynligt, men loggen viser ikke hvilke ryttere. Næste kørsel afgør det.

**Forebyggelse:** Vælges én række ud af flere, skal reglen ved lige være skrevet i koden, og alle steder skal bruge den samme funktion. En prøve bytter om på rækkerne og kræver samme svar.
