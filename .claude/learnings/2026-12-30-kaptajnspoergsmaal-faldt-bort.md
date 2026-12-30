# Et ubesvaret spørgsmål om kaptajnen faldt bort ved "Gem og åbn" (#8419, #10026)

- **Hvad:** Spilleren havde valgt en ny kaptajn og manglede at svare "Kun denne etape" eller "Resten af løbet". Blev vinduet gjort smalt imens (eller en stor tablet drejet), gemte "Gem og åbn" resten, skiftede løb og sagde intet om kaptajnen. Det samme skete bag Liste med lille skrift i browseren.
- **Rodårsag:** Tabel og telefon har hver sin rollevælger, og begge er i siden på én gang. Gem ledte kun efter et *synligt* spørgsmål. Et skjult spørgsmål talte som intet spørgsmål.
- **Fundet:** Ved at læse koden før udgivelse. Den første beskrivelse (almindelig skrift, 940-1023 px) var forkert: med sidemenuen er feltet højst 749 px dér, og tabellen kræver 936 px. Først målingen på siden viste, hvor det sker.
- **Rettelse:** Gem ser også skjulte spørgsmål, gemmer intet og viser spørgsmålet i den vælger, der ses nu. Står løbet bag Liste eller Uge, kommer det frem først.
- **Forebyggelse:** Tre browserprøver i `8419-unsaved-phone.spec.ts`, der fejler uden rettelsen.
- **Lære:** "Findes der noget ubesvaret?" må aldrig afgøres af, om det kan ses. Og en grænse, der kun er læst i koden, skal måles, før den skrives som et tal.
- **Fundet ved uafhængig læsning:** Om der spørges, var et ja/nej, som to vælgere delte. Lukkede den ene, meldte den også den andens spørgsmål væk. Nu tælles de. Samme læsning fandt, at grunden manglede, når den sidste åbne etape startede under gemmet.

## Samme dag: ventetid efter et gem, der fejler

- **Symptom:** "Gem og luk" var grå i op til 2 sekunder efter et fejlet gem (Chromium), 7,7 sekunder i WebKit på Windows. Fire WebKit-prøver fejlede; Chromium-prøverne gjorde ikke.
- **Årsag:** siden ventede 50 runder på, at kladden forsvandt. Går gemmet galt, forsvinder den aldrig. Står der en konflikt, ventede den også før gemmet.
- **Rettelse:** fanens gem svarer selv, om noget er tilbage, og siden venter kun på noget, der er på vej. Krydset giver sig selv fokus, for det gør Safari ikke.
- **Forebyggelse:** prøven måler ventetiden (under 0,9 sekund) i begge browsere. En vent med fast loft skal have en vej ud, når svaret er nej.
