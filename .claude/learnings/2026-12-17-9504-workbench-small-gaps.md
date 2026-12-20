# Ny planlægningsside: løbsdag én for lav og skjult låsegrund (#9504, 17/12)

**Symptom:** Ugeoversigten på `/planning/workbench` viste løbsdag 200, hvor resten af spillet viser 201. På computer var en rytter låst uden en synlig grund.

**Årsag:**
- `gameDaySpan` skrev databasens `game_day` (tæller fra 0) direkte. Enhedsprøven havde låst det forkerte tal fast ("41" for dag 41), så den var grøn.
- Låsegrunden lå kun i kolonnen Status, som er skjult som standard på computer. Telefonen viste den under navnet.

**Rettelse:** `gameDaySpan` går gennem `toDisplayRaceDay`. Er en rytter låst, vises Status-kolonnen med grunden i hele ord, også når den ellers er skjult, så rækken stadig er 33 px. Og Træn nu-beskeden genbruger den fælles `TrainNowLockBanner`.

**Forebyg:**
- Et vist løbsdagstal kommer altid fra `toDisplayRaceDay`. En prøve skal skrive det tal, spilleren skal se, ikke det databasen har.
- Skjules en kolonne som standard, skal det, spilleren skal bruge for at forstå en lås, stå et andet sted.
- Et spørgsmål før et link skal dække alt ugemt på siden. Første udgave spurgte kun for den åbne trup, ikke for en kladde fra Handlinger, og kun ved to links. Nu sidder vagten i routeren (`lib/leaveGuard.ts`), så nye links er dækket af sig selv.
- "Ved ikke endnu" må ikke svares som "nej": mens løbet blev hentet, sagde fladen "intet ugemt", selvom der lå en husket kladde.
- En prøve med `.first()` på en overskrift, der findes to steder, består også, når den ene fjernes. Peg på den præcise overskrift.

- Et spørgsmål skal stilles før den handling, der ikke kan fortrydes. Log ud navigerede først efter udlogningen, så et nej kom for sent. Den spørger nu selv med `confirmLeave`.
- Udled ikke "har denne flade noget ugemt?" af en fælles spærre. Genindlæsnings-vagten rummer også Sæson og NPS-boksen, så fanen melder nu selv sin kladde.
- Et flag, der venter på en hændelse, skal tåle, at den aldrig kommer. Vagtens eget skridt tilbage kendes nu på, hvor det lander.
- Samme sti er ikke samme flade: et link til `?day=N&scope=others` lagde et trin på siden, og browserens tilbage fjernede dags-tavlen med kladden. Vagten spørger nu siden (`mayMove`), hvad et skift af parametre koster.
- Chrome kører lyttere på `window` i den rækkefølge, de er sat op, også med capture (målt i Chromium 159; WebKit kører capture først). Vagtens popstate-lytter kom efter routerens, så fladen var væk, før den spurgte. Den sættes nu op i `main.jsx` før routeren. Enhedsprøvens falske browser antog den anden rækkefølge og var derfor grøn; kun browserprøven så det.
- `supabase.auth.signOut()` kaster ikke ved netfejl: den returnerer `{ error }` og beholder sessionen. `scope: "local"` fjerner den uden netværk.
