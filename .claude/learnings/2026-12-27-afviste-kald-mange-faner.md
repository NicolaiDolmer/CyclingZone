# Spillerens egne handlinger blev afvist, når mange faner var åbne (#9369, #9936)

## Hvad skete der
En spiller med mange åbne faner fik afvist en kontraktforlængelse. En anden årsag gav afviste træningsvalg:
de delte grænse med køb og salg. Forumkontakter delte grænse med indlæg.

## Rodårsag
Grænserne skelnede ikke mellem det, spilleren gør, og det, siden selv henter. Siden kunne derfor bruge
hele kvoten, og så var der ikke plads til spillerens klik.

## Hvorfor så vi det ikke
Kun én af grænserne skrev i loggen. De fleste afvisninger var usynlige, indtil http-loggen blev talt.

## Rettelse
- Baggrundskald og hentninger har hvert sit loft inden for den samme samlede grænse. De kan ikke bruge pladsen til handlinger og de opslag, handlinger kræver.
- Træningsvalg, den viste side og forumkontakter har egne grænser.
- Alle grænser logger, samlet pr. minut og uden id'er.

## Forebyggelse
- `apiQuotaShares.test.ts` afspiller de målte kald fra 30 og 60 faner gennem den rigtige kode og kræver, at handlingen går igennem.
- En prøve fejler, hvis en grænse ikke logger, eller hvis en rute på listen ikke findes.

## Lærdom
- En POST er ikke altid en handling. Hentninger sendt som POST fyldte først den plads, der var holdt fri. Prøven med 60 faner fangede det.
- Afprøv kvoter med målte kald, ikke med skøn.
- Grænser, der bygger på hinanden, skal skifte minut samtidig. Første udgave havde tre ure, og pladsen til handlinger kunne bruges op ved et skift. Den uafhængige kontrol fandt det.
- Prøv hele forløbet, ikke kun det sidste kald. Prisen skal hentes, før "Forlæng" kan trykkes, og den blev stadig afvist, selv om selve forlængelsen havde plads.
- Tjek, at en ny prøve fejler uden rettelsen. Første prøve af urene bestod også med fejlen.
