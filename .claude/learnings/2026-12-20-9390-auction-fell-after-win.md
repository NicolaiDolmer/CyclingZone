# Postmortem · 2026-12-20 · En vundet auktion kunne falde

## Hvad skete der?
16 auktioner (juni-oktober) står som "completed" med en vinder, der hverken betalte eller fik rytteren. Vinderen havde bud, der var dækket, da de blev lagt, men pengene eller pladsen var væk, da auktionen lukkede.

## Root cause
Fem uafhængige veje kunne tage det, et førende bud havde reserveret, mellem bud og lukning:
1. Saldotræk (løn, drift, renter, bøder, køb) blev ikke målt mod de penge, buddene bandt.
2. Faste udgifter blev trukket, selv om pengene var bundet.
3. En rytter på aktiv auktion kunne flyttes, pensioneres eller slettes (admin, retirement).
4. Et bud kunne lande efter lukningens læsning (klientens ur, ingen lås på rækken).
5. Autobud optog ingen plads, og ungdomspladser blev talt forskelligt ved bud og ved lukning.

Hver vagt var korrekt for sig, men ingen regel ejede invarianten "det, buddet binder, er der ved lukning".

## Fix
PR #9607 (cde5b4883), bag kontakten `auction_no_fall_9390`. Én regel pr. vej i databasen, så den gælder alle skrivere: saldogulv, ventende faste udgifter (ældste først), rytterlås, claim ved lukning på databasens ur, plads for autobud og ens ungdomstælling. Rollback: `database/manual/2026-12-20-9390-auction-no-fall-rollback.sql`. Gamle rækker: `scripts/repair-9390-fallen-auctions.mjs` (tørkørsel som standard, ejer-gated).

## Forhindret-fremover
- PGlite-prøver mod prod-funktionernes kroppe i tre tilstande (prod viser hullet, slukket = uændret, tændt = lukket), én pr. vej.
- PG17-prøve med to rigtige forbindelser i CI (lukning og træk mod et bud under vejs).
- Opus-dom og tre Codex-runder fandt fire fejl i selve rettelsen, bl.a. at skyld målt efter et træk tæller forkert. Prøverne dækker nu hver af dem.

## Læring
En penge- eller pladsgaranti skal ejes af én regel i databasen, ikke af summen af vagter i hver kodevej. Når en kontrol måles efter et træk, skal formlen tjekkes for det tilfælde. "Ledig saldo" er ikke det samme før og efter trækket.
