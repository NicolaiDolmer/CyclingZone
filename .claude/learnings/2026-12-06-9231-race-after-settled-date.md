# 2026-12-06: et løb blev kørt efter sin træningsdato var afregnet (#9231, #9205)

## Hvad skete
Et junior-etapeløb fik sit felt for sent. Etape 1 (planlagt 4/12) blev kørt 5/12. Én startende havde allerede en færdig træningsafregning for 4/12, så ledgeren afviste etapens belastning, og træthedstrinnet fejlede hvert 5. minut ("Race load arrived after date settlement").

## Rodårsag
Tre steder kunne sætte en rytter ind i et løb uden at spørge ledgeren, om hans dag stadig var åben: sweepen (autofyld), Race Hub-udfyld/regenerate og manuel udtagelse. Motoren tjekkede heller ikke datoen før første skrivning af etapen.

## Rettelse
- #9215: et løb uden felt ved første start aflyses varigt (`completed` + `cancelled_at`).
- #9243: motoren tjekker datoen før første skrivning. Etape 1 aflyses med `missed_date` kun når feltet bliver tomt, og senere etaper holdes. Desuden ejer-gated reparations-SQL.
- #9244: alle indgange udelukker ryttere med afregnet dato, og manuel tilføjelse afvises med en sand tekst. Etape 1 tager afregnede ud i hukommelsen, og rækkerne slettes først lige før skrivningen, så et fejlet forsøg ikke mister besked eller aflysningsgrund.
- Fund 3 (A+): startlisten ejer datoen atomisk. En trigger på `race_entries` tager rytterens datolås (try-lås, aldrig vent) og afviser en afregnet dato, og en trigger på `training_rider_ticks` afviser træning på et slot, hvor rytteren står på startlisten. Samtidighed testet med to forbindelser på PostgreSQL 17.

## Forebyggelse og læring
- En regel, ledgeren håndhæver (dato lukket), skal også håndhæves ved hver indgang, der skaber det, ledgeren senere skal bogføre. Ellers ses fejlen først ved bogføringen, og så er etapen allerede kørt.
- Slet aldrig data i et forsøg, der kan fejle bagefter. Filtrér i hukommelsen, og skriv sletningen sammen med det, der gør den sand.
- Stablede kladde-PR'er kører ikke CI. Kør hele backend-suiten lokalt før push (7 røde #7733-tests stod uset i #9243).
- Afregnede datoer læses aldrig for hele sæsonen: tabellen har intet indeks på `tick_date`. Læs kun datoer for forsinkede løb, og brug keyset-paginering.
- Et tjek, der kan stoppe et holds afregning, skal være en streng delmængde af JS-reglen, det spejler. Mutationstest hvert led i delmængden.
