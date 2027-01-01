# Postmortem · 2027-01-01 · Målstigningen stod uden navn på ruten

## Hvad skete der?
På Planlægning manglede Col de Vars sit navn, selv om mærket med kategorien stod der. På løbssidens Taktik manglede målstigningen på Tour de la Vistule etape 7.

## Root cause
To tegninger havde hver sin kopi af reglen for navne. Begge så kun på bredden: et navn optog hele tegningens højde. En stigning lige før mål spærrede derfor for målstigningen, og ved højre kant er der kun plads på den ene side. Ved samme kategori kom den tidligste først, så målet kom sidst.

## Fix
Én fælles regel i `frontend/src/components/race/climbLabels.ts`: målstigningen først, så kategori, så flest stigningsmeter. Felterne har både bredde og højde, og navnet kan stå over sit mærke. Er der stadig ikke plads, deles navnet på to linjer, og målstigningens navn kan stå øverst på målstregen. En tekst står aldrig lige over en anden stignings mærke, for så ligner den dens navn.

## Forhindret-fremover
`climbLabels.test.ts` prøver målet ved højre kant og 400 tilfældige tætte ruter, og `8419-climb-names.spec.ts` måler felterne i browseren på computer og telefon. Den ene regel bruges af både Etape-fanen, løbssiden og Planlægning.

## Læring
TASTE P19 lover navn, kategori og højde. Det vigtigste navn skal have plads først, og det skal måles på rigtige ruter i alle bredder. En måling af, at alle navne er der, er ikke nok: først billederne viste et navn, der så ud til at høre til den forkerte stigning.
