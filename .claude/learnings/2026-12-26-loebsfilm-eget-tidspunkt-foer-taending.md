# Postmortem · 2026-12-26 · Tre fejl i filmen på gruppens eget tidspunkt, fundet før tænding

## Hvad skete der?
Fundet af uafhængige læsere, mens kontakten `film_own_time_6350` var slukket. Ingen spiller har set dem.
- Linjen, der samler resten af grupperne, viste en afstand, også når løbsloggen ikke havde målt nogen af dem.
- Et tryk på en samlet linje kunne gøre den mindre, fx fra to grupper til én.
- Var vinderen i mål, lovede filmen resten af etapen, når den kørte, men Afspil startede forfra.

## Root cause
- Filmen regner selv, hvor en umålt gruppe er, for at kunne tegne den. Det skøn gik videre til teksten uden sit mærke.
- Et tryk stillede uret på den hændelse, der stod sidst på linjen. Loggen kan stemple den før en af de andre.
- Afspil kendte kun stedet, ikke at der stadig manglede meldinger bagfra. Den første rettelse viste dem alle på én gang
  og stoppede, så knappen så død ud. Prøven låste den opførsel fast; en uafhængig sammenligning med filmen i dag fandt den.
- Linjens tid var altid den, hvor afstanden blev kendt. I mål er det gruppens tid og ikke rytterens.

## Fix
- `pickGroups` tæller de umålte, og linjen siger "Ikke målt" eller hvor mange det gælder.
- Linjens tid er den, hvor alle dens hændelser er sket.
- Mangler der meldinger efter vinderen, går Afspil videre fra melding til melding. Derefter starter den forfra som før.
- Holder et angreb hjem, står rytterens egen måltid på linjen, ikke tiden for gruppen bagved.

## Forhindret-fremover
Prøver i `V6RaceFilm.switches.test.ts`, `v6OwnTimeReport.test.ts` og `6350-own-time.spec.ts`. Prøven for stop ved
tryk styrer nu selv uret i stedet for at vente i rigtig tid.

## Læring
Et tal, filmen selv har regnet, skal bære sit mærke hele vejen til teksten. Prøv altid linjen, der samler resten.
