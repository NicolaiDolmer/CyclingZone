# Dansk tekst i beskeder på andre sprog (#9953)

- **Symptom:** spillere på engelsk, spansk, fransk og hollandsk fik danske sætninger midt i bestyrelsens beskeder. Push og Discord viste `{goalLabel}` i bonustilbuddet.
- **Rodårsag:** beskeden oversættes fra kode og parametre, men fire kaldsteder lagde en færdig dansk sætning eller etiket i parametrene. Kontrollen af skabelonerne så kun på skabelonen. Nøgler i parametre (`goalLabelKey`) blev kun slået op i frontend, ikke i `i18nServer.js`.
- **Rettelse:** etiketter sendes som nøgle, og serveren slår nøgler op som frontend. Skabelonerne viser ikke længere `{headline}`, `{summary}` og den gamle `{chairmanLabel}`, så gamle beskeder også er rene uden at data ændres. De tre planbeskeder sendes ikke, når den nye bestyrelsesplan er tændt (#5849); dommen regnes som før.
- **Forebyggelse:** `backend/lib/noticeParams9953.test.js` fejler, hvis `messageParams` eller `titleParams` får et felt som `x.label` eller `x.summary`.
- **Gamle rækker:** rækker fra før 30/8 hed `midMessageKey` og viste rå pladsholdere; visningen kender nu begge navne. De ældste rækker uden kode gemmer hele teksten og kan stadig være på dansk.
- **Kontrollen ser ikke:** en færdig sætning, der først lægges i en variabel med et neutralt navn.
