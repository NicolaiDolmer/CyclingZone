# Programtekster passede ikke med programmets dage (#8394)

- **Symptom:** Bjergrytter lovede klatreintervaller tre gange om ugen, men har fire intervaldage, hvoraf to er på stigninger. Sprinter lovede rolige dage mellem de to sprintdage, men har vifteøvelser (hård dag) om onsdagen.
- **Rodårsag:** Teksten og ugens dage står ved siden af hinanden i `backend/lib/trainingPrograms.js`, men intet holdt dem op mod hinanden. Drift-prøven sammenligner kun kataloget med preview-kopien, så begge kunne være forkerte.
- **Rettelse:** Teksterne er rettet, og en prøve tæller dagene i de to programmer og kræver, at teksten siger det samme.
- **Læring:** Et tal i en spillertekst skal have en prøve, der tæller det i de data, teksten beskriver.
