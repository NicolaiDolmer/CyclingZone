# Løbsfilmen: meldingen på det tidspunkt, gruppen selv er fremme (#6350)

Dato: 23/12-2026. Bygger oven på angrebsfilmen (#8045). Bag sin egen kontakt `film_own_time_6350`, slukket fra start.

## Hvad ejeren har valgt

- **1A** ([21/12](https://github.com/NicolaiDolmer/CyclingZone/issues/6350#issuecomment-7913387729)): først det rigtige tidspunkt i den film, der findes, derefter den korte forklaring direkte ved hændelsen.
- **2A og 3A** ([21/12](https://github.com/NicolaiDolmer/CyclingZone/issues/6350#issuecomment-7913937774)): rækkefølgen er hændelse, gruppens forklaring, egne ryttere. Et tryk på en melding med tid sætter filmen på pause ved den præcise løbstid og viser gruppen, hvor det skete, og hvor fronten var samtidig.
- 12/11: aldrig et interval, kun tidspunktet for handlingen.

## Fejlen

Filmen styres af frontens kilometer. En melding om en gruppe længere tilbage kommer derfor frem, når **fronten** passerer stedet, selv om gruppen først er der senere. På de 785 landevejsetaper i sæson 6 gælder det en tredjedel af linjerne, og halvdelen af dem kommer mere end et minut for tidligt. Grupperne under filmen har samme fejl: de vises, som de var, da hver gruppe selv passerede stedet.

Filmens ur har en fejl oveni. Mellem to målinger af afstanden er fronten tegnet med jævn fart. Ligger der både flad vej og en stigning imellem, kan uret stå flere minutter forkert, og så kan en gruppe se ud til at være foran fronten.

## Reglerne

1. **Tiden på linjen = filmens ur, når linjen kommer frem = filmens ur efter et tryk på linjen.**
2. Kun tider, der står i løbsloggen, bruges som en meldings tid. Mangler tiden, følger meldingen kilometeren som i dag, og der står ingen tid på linjen. Undtagelsen er det, fronten selv passerer (en top, en mellemspurt og et udbrud, der bliver til): dér er tiden frontens.
3. **Filmens ur** er løbshistoriens førerlinje, rettet dér, hvor loggens egne tider modsiger den (en gruppe ved fronten bliver hentet, kører fra eller bliver sat). En afvigelse på få sekunder rettes ikke.
4. **Grupperne vises på samme tid.** Hver gruppe står dér, hvor den er, når uret viser tiden, med de ryttere den har dér. En rytter er altid i præcis én gruppe.
5. **En melding kan vokse.** Samler en linje flere hændelser, fortæller den kun dem, der er sket. Går der mere end to minutter imellem dem, bliver de til flere linjer. Deles flere grupper samme sted, står grupperne med dine egne ryttere for sig, én linje pr. årsag. De øvrige grupper samles i én linje. I mål er alle ryttere og grupper fra dagens film med.
6. **En afstand** (feltet er nu 3 minutter efter) kendes først, når den bageste gruppe er målt, og har den tid.
7. **Forklaringen** står kun, når gruppen tabte tid, og loggen har en årsag. Den gælder gruppen, aldrig en enkelt rytter. Samler linjen flere grupper, står forklaringen kun, når de alle har den samme årsag. En ordre er privat: at en gruppe kørte i grupetto efter ordre, står der kun, når alle i gruppen er dine egne. En blandet årsag er gruppens og står aldrig ved en enkelt rytter.
8. **Den valgte gruppe** (3A) får en guldring om sin prik på ruten og en svag bund i listen under filmen, og den er altid med på listen. Står gruppen mere end en kilometer fra hændelsens sted, passer loggens tid og sted ikke sammen, og så markeres ingen gruppe. En angribers afstand er undtagelsen: den kendes først, når gruppen bagved er målt, og imens er han kørt videre.
9. **Et løb uden præcise tider** vises som i dag.
10. **Sammen med angrebsfilmen (#8045)** er grupperne stadig urets egne. En angriber, loggen kun kender fra sit afsæt, bliver i den gruppe, han kørte fra, til afstanden er målt. Ingen rytter og ingen gruppe må forsvinde fra listen, fordi et hul er ukendt. Han flyttes først, når hans eget skift er sket: en anden angriber længere fremme på vejen siger intet om, hvor langt han selv er. Mangler skiftet en tid, gælder hans egen gruppes passage af stedet.
11. **En rytter, der bliver sat alene, nævnes ved navn** (»Halvorsen bliver sat«), så forklaringen under sætningen handler om ham. Bliver flere sat, står der som i dag, hvor mange grupper det er.
12. **Et ryk fremad er ikke en gruppe, der bliver sat.** Loggen skriver det som et split med negativt hul, og dagens film tæller det med. Her falder det ud; angrebet har sin egen linje.

## Sådan er det bygget

- `v6FilmClock.ts`: uret og grupperne på samme tid, kun ud fra løbshistorien og loggens egne tider.
- `v6OwnTimeReport.ts`: referatets linjer på uret, årsagen til et split og gruppen, en linje handler om.
- `V6OwnTimeDetails.tsx`: linjens indhold i ejerens rækkefølge (2A) og kontakten.
- `V6RaceFilm.tsx` bruger dem kun, når kontakten svarer ja, og loggen har præcise tider. Ellers går hver linje samme vej som før.

## Hvad der ikke ændres

Løbsmotoren, løbsloggen, resultater, løbshistoriens kontrakt, udvalget af linjer (højst otte plus mellemtider), referatet under filmen og filmen med kontakten slukket.

## Prøver

- Settimana Preview etape 2: gruppen med Halvorsen og Damgaard er skjult kl. 2:48:32, 2:49:17, 2:50:02 og lige før 2:50:05,30, og står der fra 2:50:05,30. Det samme ved tryk, tastatur, kapitel, tilbagespoling og ny afspilning.
- To grupper på samme sted til forskellig tid.
- Alle 785 etaper, også med angrebsfilmen tændt: ingen linje før sin egen tid, hver rytter i én gruppe, gruppens ryttere som i loggen ved hver måling, ingen gruppe foran fronten.
- Slukket: samme skærm som før på alle etaper.
