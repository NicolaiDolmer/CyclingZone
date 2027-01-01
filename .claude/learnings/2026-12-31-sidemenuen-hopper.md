# Sidemenuen rykkede, mens tallene blev hentet (#9181)

**Symptom:** på computer rykkede menupunkterne 73-133 px ned kort efter, at siden blev vist. Et hurtigt klik ramte punktet ved siden af ("Daglig træning" blev til "Forum" i `10001-optional-parts.spec.ts`).

**Rodårsag:** hver linje over menupunkterne blev først tegnet, når dens eget svar kom: søgerækken (session), division, saldo, bundet i bud, låste salg, Pro-mærket, antal online og "Min profil". Op til fem ryk pr. indlæsning. #9156 målte sidernes hop og udelod sidemenuen.

**Rettelse:** toppen huskes i sin form pr. spiller (`menuHeaderShape.ts`, aldrig beløb), og linjer, der ikke er hentet, tegnes usynligt i samme skrift. Ingen faste pixeltal, så den færdige menu er uændret.

**Forebyggelse:** `9181-menu-stands-still.spec.ts` slipper svarene løs ét ad gangen i to rækkefølger og kræver samme placering efter hvert svar. En ny linje over menupunkterne, der henter data, skal have en reserveret plads i `useMenuHeader`.

**Ikke løst her:** punkter bag kontakter kan stadig komme til, når kontakterne hentes, før enheden har husket dem.

**Fanget i gennemlæsningen:** menuens top læste reservationen med `skipToken` på samme nøgle som saldoen. I TanStack Query overtager den sidst tegnede læser opslagets funktion, så genhentningen efter et bud fejlede, og hele saldoen stod der. En medlæser skal have den rigtige `queryFn` og `enabled: false` (`menuBalance9181.vitest.tsx`).
