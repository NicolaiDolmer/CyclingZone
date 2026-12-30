# Hold uden gruppe fik mærket FØRER (#9978, efter PR 10061)

**Symptom:** på afsluttede sæsoner fik et hold med 0 point mærket FØRER i en tabel, der kun hed "Division 1" eller "Division 2".

**Årsag:** da slutstillingen blev delt op pr. gruppe, blev hold uden `league_division_id` også til deres egen tabel. Nr. 1 i enhver tabel fik mærket. Prøvedata havde ingen hold uden gruppe med plads 1, så hverken prøver, billeder eller gennemlæsning viste det.

**Rettelse:** mærket kræver, at holdet havde en gruppe. Prøven fejler på den gamle kode.

**Fremover:** når en liste deles op efter en nøgle, skal rækkerne uden nøgle med i prøven og på billedet, og de skal tælles i de rigtige data først.
