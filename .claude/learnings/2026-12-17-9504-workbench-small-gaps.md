# Ny planlægningsside: løbsdag én for lav og skjult låsegrund (#9504, 17/12)

**Symptom:** Ugeoversigten på `/planning/workbench` viste løbsdag 200, hvor resten af spillet viser 201. På computer var en rytter låst uden en synlig grund.

**Årsag:**
- `gameDaySpan` skrev databasens `game_day` (tæller fra 0) direkte. Enhedsprøven havde låst det forkerte tal fast ("41" for dag 41), så den var grøn.
- Låsegrunden lå kun i kolonnen Status, som er skjult som standard på computer. Telefonen viste den under navnet.

**Rettelse:** `gameDaySpan` går gennem `toDisplayRaceDay`. Er Status skjult, står grunden under navnet, og Træn nu-beskeden genbruger den fælles `TrainNowLockBanner`.

**Forebyg:**
- Et vist løbsdagstal kommer altid fra `toDisplayRaceDay`. En prøve skal skrive det tal, spilleren skal se, ikke det databasen har.
- Skjules en kolonne som standard, skal det, spilleren skal bruge for at forstå en lås, stå et andet sted.
