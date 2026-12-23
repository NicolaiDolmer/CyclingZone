# En halvt skrevet kalender kunne melde OK (#9164)

**Symptom:** `buildSeasonCalendar.js --apply` sluttede med exitkode 0, selv om løb manglede etapeprofiler eller tider. Fundet ved gennemlæsning, før kalenderen til sæson 7 blev skrevet. Ingen kalender i driften er ramt af det, så vidt vi ved.

**Rodårsag:** Kontrollen efter skrivningen talte rækkerne og skrev tallene ud, men dømte kun, om der var mere end nul. Ungdommens vej så kun på antal løb og etaper i fortiden.

**Rettelse:** `calendarShortfalls` sammenligner databasen med planen: antal løb i hver gruppe, og en profil og en tid for hver etape i hvert løb. Senior og ungdom bruger samme kontrol. En mangel giver exitkode 1 og nævnes med løb og etape. Øjebliksbilledet før en erstatning læste siderne uden fast rækkefølge og kunne springe rækker over. Det bruger nu samme læsefunktion som kontrollen.

**Lær af det:** En kontrol skal vide, hvad der burde stå der. Tal uden en forventning bliver kun til tekst, som ingen læser. `calendarCompleteness9164.test.ts` fjerner én ting ad gangen og kræver exitkode 1.
