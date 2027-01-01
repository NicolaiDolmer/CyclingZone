# Postmortem · 2026-12-31 · En vist linje i løbsfilmen kunne skifte, mens man så den

## Hvad skete der?
Fundet, mens kontakten `film_own_time_6350` var slukket. Ingen spiller har set det.
- En linje, der samler flere grupper, voksede: først "3 ryttere bliver hentet", og et øjeblik efter stod der 4 og en ny
  kilometer på den samme linje.
- "Ikke målt" stod mange gange under hinanden.
- På få etaper forsvandt "En gruppe bliver sat" helt fra referatet.
- Mellemtiderne kom først frem ved mål, når resultatet var skjult, og flyttede så de linjer, man allerede havde læst.

## Root cause
- Referatet blev regnet forfra for hvert øjeblik ud fra det, der var sket indtil da. En samlet linje var derfor aldrig færdig.
- Et ryk fremad står i loggen som en afsætning. Det blev valgt fra, efter at det havde brugt en af referatets få pladser.
- Den første rettelse gav hver gruppe sin egen linje, når tiderne ikke var helt ens. Loggens tider har hundrededele, så
  næsten intet blev samlet. Den stoppede også listen ved den første linje, der ikke var kendt endnu, mens rækkefølgen
  fulgte den tid, linjen viste. Et angreb, der holder hjem, viser rytterens måltid, men kendes først senere. Så kunne et
  tryk skjule den linje, man trykkede på. Forfatterens egne tal viste ingen af delene. En uafhængig læser fandt dem.

## Fix
- Alle linjer bliver lagt fast én gang. Den viste liste er altid begyndelsen af det samme referat.
- Grupper, der bliver sat lige efter hinanden, er én linje. Den kommer først, når den sidste er sat.
- På samme sted står linjerne i den rækkefølge, de bliver kendt. Ville uret gå tilbage, står tiden tom.
- En ukendt tid står tom og bliver kun læst op for skærmlæsere.
- Pladsen i referatet går til den ægte afsætning, når et ryk fremad er valgt fra.
- Mellemtiderne følger filmen, også når resultatet er skjult.

## Forhindret-fremover
Prøverne kræver, at en vist linje er helt ens senere, at mange små afsætninger bliver én linje, og at et tryk på enhver
linje viser linjen selv. Når en linje skal stå fast, måles tre ting sammen: skifter den, kommer der flere ens linjer,
og findes linjen efter et tryk.
