# Postmortem · 2026-12-25 · Den nye planlægningsside var dårligere end den gamle på 14 punkter

## Hvad skete der?
En prøve af den nye planlægningsside (kun beta) fandt 14 steder, hvor den var dårligere end den gamle: "Ingen problemer", mens løb manglede trup, en skadet rytter, der talte som klar, en afskåret kolonne på telefon og en for bred trup-tabel på dansk.

## Root cause
- **Hver visning talte selv.** Toppen, løbslisten og sæsonen havde hver sin udregning af "mangler trup", med forskelligt tidsrum og uden skader.
- **Tabellen målte kun rammen.** Målingen kørte, når rammen ændrede bredde, ikke når flag, skadesdato og formtop kom ind bagefter og gjorde indholdet bredere. Engelske ord var korte nok til at skjule det.
- **Låsen blev gættet.** Den nye side låste alle ryttere i et andet løb. Den gamle låste kun dem, spilleren selv havde udtaget.

## Fix
Én fælles tælling (`squadNeed`, `injuredCounts`) bag alle visninger, tabellens indhold måles også, og låsen følger dags-tavlens regel (`hardBindingsFrom`).

## Forhindret-fremover
`planningGroupA.test.ts` har en prøve pr. fund, og to browserprøver dækker de gamle links og løbsmenuen på telefon.

## Læring
En side, der skal afløse en anden, prøves på dansk ved 1280 og på telefon ved 360, med data, der kommer sent. Regler hentes i den gamle sides kode, ikke fra hukommelsen.

Den uafhængige sammenligning (ui-compare) fandt ti nye mangler i selve rettelserne, bl.a. to forskellige tal for samme løb og en Gem-knap, der var slået fra ved siden af en ugemt kladde. En ny tælleregel skal ind alle steder, der viser tallet, i samme ændring.
