# Samme grund stod flere gange under en linje i løbsfilmen

- **Symptom:** "Hullet faldt på Salita di Fedaia." stod to eller flere gange under den samme linje. Målt på 80 af 785 etaper i sæson 6.
- **Årsag:** et udbrud, der hentes i flere dele, bliver samlet til én linje. Hver del havde sin egen grund, og ingen spurgte, om den allerede stod der.
- **Rettelse:** `raceStoryModel.ts` tilføjer kun en grund, linjen ikke har i forvejen. Forskellige grunde bliver stående.
- **Bevis:** hele filmen tegnet før og efter på alle 785 etaper. 80 ændres, og kun gentagelserne er væk. 705 er tegn for tegn ens.
- **Forebyggelse:** når flere hændelser samles i én visning, skal deres følgetekster også samles. Prøven bruger et udbrud, der hentes i to dele.
- **Samme sted:** var kaptajnen selv foran, stod hans navn to gange ("Holdet omkring Pedersen jagter ikke. Det har Pedersen foran."). Den linje har nu sin egen ordlyd.
