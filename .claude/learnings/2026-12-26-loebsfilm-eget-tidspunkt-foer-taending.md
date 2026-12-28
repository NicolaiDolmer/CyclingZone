# Postmortem · 2026-12-26 · Fem fejl i filmen på gruppens eget tidspunkt, fundet før tænding

## Hvad skete der?
Fundet af uafhængige læsere, mens kontakten `film_own_time_6350` var slukket. Ingen spiller har set dem.
- Linjen, der samler resten af grupperne, viste en afstand, også når løbsloggen ikke havde målt nogen af dem.
- Et tryk på en samlet linje kunne gøre den mindre, fx fra to grupper til én.
- Var vinderen i mål, lovede filmen resten af etapen, når den kørte, men Afspil startede forfra.
- På få etaper stod en gruppe forkert, eller den forkerte gruppe stod som forrest, selv om løbsloggen havde afstanden.
- Kilometeren sprang frem og tilbage ned gennem referatet, og den samme kilometer kom igen med en ny situation. Ejeren
  så det på et billede 27/12.

## Root cause
- Filmen regner selv, hvor en umålt gruppe er, for at kunne tegne den. Det skøn gik videre til teksten uden sit mærke.
- Et tryk stillede uret på den hændelse, der stod sidst på linjen. Loggen kan stemple den før en af de andre.
- Afspil kendte kun stedet, ikke at der stadig manglede meldinger bagfra. Den første rettelse viste dem alle på én gang
  og stoppede, så knappen så død ud. Prøven låste den opførsel fast; en uafhængig sammenligning med filmen i dag fandt den.
- Linjens tid var altid den, hvor afstanden blev kendt. I mål er det gruppens tid og ikke rytterens.
- Filmen brugte kun en måling, når historien havde gruppen på stedet under samme navn. Historien mangler gruppen, når
  loggen nævner de samme ryttere i to grupper, og den kan bruge navnet på en gruppe, der er gået op i en anden.
- Loggen måler hver gruppe ved faste steder, og grupperne kommer forbi på hver sin tid. Referatet var ordnet efter
  løbets tid, men kilometeren var stedet, hvor gruppen blev målt. To akser i én liste.

## Fix
- `pickGroups` tæller de umålte, og linjen siger "Ikke målt" eller hvor mange det gælder.
- Linjens tid er den, hvor alle dens hændelser er sket.
- Mangler der meldinger efter vinderen, går Afspil videre fra melding til melding. Derefter starter den forfra som før.
- Har loggen selv skrevet gruppens afstand, gælder den, også når historien ikke har gruppen. Er den, der fører, ikke på
  listen, står ingen anden som forrest.
- Det gælder kun, når loggen nævner den manglende gruppe igen. Styrter eller udgår de sidste i den, opløser motoren den
  uden et ord, og så er det gruppen bagved, der fører.
- Holder et angreb hjem, står rytterens egen måltid på linjen, ikke tiden for gruppen bagved.
- Sted og tid på en linje er nu begge løbets: hvor de forreste er, når det sker, som filmen selv viser efter et tryk. Det,
  der sker samme sted i løbet, er ét sæt med kilometeren én gang. Sker det længere tilbage, siger linjen hvor langt.

## Forhindret-fremover
En prøve kører motoren på ruter af alle slags og læser reglen af det, der står på skærmen: aldrig en kilometer eller en
tid tilbage, og aldrig samme kilometer igen.
Prøver i `v6FilmClock.test.ts`, `V6RaceFilm.switches.test.ts`, `v6OwnTimeReport.test.ts` og `6350-own-time.spec.ts`. Prøven for stop ved
tryk styrer nu selv uret i stedet for at vente i rigtig tid.

## Læring
Et tal, filmen selv har regnet, skal bære sit mærke hele vejen til teksten. Prøv altid linjen, der samler resten.
En kontrol mod loggen skal tælle det, den springer over. Den første sprang rækker over, hvor filmen havde gruppen et
andet sted, og meldte derfor nul forkerte.
En liste, der går fremad, skal vise det samme mål, som den er ordnet efter. Kontrollen så kun på hver linje for sig, ikke på
rækkefølgen, som en spiller læser den.

Hver kontakt var prøvet for sig, og prøverne så efter, om det nye var rigtigt. Ingen så efter, hvad der var forsvundet, når
begge var tændt: jagten kunne ikke foldes ud, navne blev skåret af, og vinderen stod midt i målbilledet. Hold altid den
færdige skærm med alle kontakter tændt op mod i dag, før nogen spørges om at tænde (docs/design/UI_SAMMENLIGNING.md).
