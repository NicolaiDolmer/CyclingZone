# En kontakt, der ikke kan læses, er ikke slukket (#9588)

Gem-vagten for træning kl. 24 læste sin kontakt gennem `readFlagStage`. Den giver
`null` både for en manglende række og for et fejlet opslag. Vagten tog begge som
"slukket", så et gem kunne ændre gårsdagens træning, hvis databasen svigtede kort.
Fundet i Opus-dommen 18/12, før kontakten blev tændt. Ingen spiller nåede at blive ramt.

Samme PR: `training_previous_date_open` tjekkede kun de første tegn i en logværdi, før
den blev lavet om til et tidspunkt. Én ødelagt række kunne stoppe registrering og gem for
alle hold.

- En vagt, der beskytter data, skal læse strengt og kende forskel på "slukket" og "ved ikke".
- "Ved ikke" må ikke blokere alt for altid: prøv igen, og brug en ældre læsning, når den
  beviseligt stadig gælder (her: samme danske dato).
- Lav tekst fra en log om til et tidspunkt med en funktion, der giver NULL ved fejl.
- Et tal i en slukningsopskrift skal tælle det, der endnu ikke er begyndt. "0 åbne rækker"
  er også sandt et sekund efter midnat, før natten har oprettet nogen.
