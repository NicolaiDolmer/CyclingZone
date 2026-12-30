# Serverens svar om en rytter fulgte ikke databasens regler for felter

**Dato:** 23/12 2026 · **Sag:** #1162, #6110

## Hvad skete der

Databasen bestemmer felt for felt, hvad en spiller må læse om en rytter. Serveren ser hele rækken og skal selv
fjerne resten, før den svarer. Ruten for en enkelt rytter havde sin egen korte liste, og den blev ikke fulgt op,
da databasen fik flere interne felter. Funktionen, der skulle gøre det, var skrevet, men ingen kaldte den.

## Årsag

- To lister over det samme: databasens og rutens. Kun den ene blev ændret.
- Prøven læste kildeteksten og så efter to bestemte linjer. Den kunne ikke opdage et felt, den ikke kendte.
- En kommentar i migrationen huskede på opgaven, men ingen kontrol fejlede, da den ikke blev gjort.

## Rettelse

Én liste i `backend/lib/riderPlayerView.ts`, som alle svar med en hel rytter-række bruger. Prøven kører ruten med
en falsk database og ser på det færdige svar.

## Forebyggelse

- Prøven henter de skjulte kolonner fra migrationerne og fra `lint-riders-column-grant.mjs`. Skjules en ny kolonne,
  fejler den, til kolonnen også står på listen.
- En anden prøve fejler, hvis en ny rute henter alle kolonner på en rytter.
- En funktion, der skal beskytte noget, er først færdig, når en prøve viser, at svaret er beskyttet.
