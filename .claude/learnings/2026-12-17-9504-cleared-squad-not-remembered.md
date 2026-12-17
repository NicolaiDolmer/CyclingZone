# En ryddet trup kunne ikke gemmes og blev ikke husket (#9504)

- **Symptom:** På den nye planlægningsside var Gem spærret efter Ryd udtagelse ("mangler kaptajn"). Fjern udtagelser under Handlinger kunne gemmes, men assistenten fyldte løbene igen.
- **Årsag:** Siden genbrugte den gamle sides regel, der altid kræver en kaptajn, også uden ryttere. Og et tomt gem satte aldrig `race_entry_clears`; kun Ryd dag/alt gør det, og de knapper findes ikke på den nye side.
- **Hvorfor ikke fanget:** Prøverne så på, at et tomt gem blev sendt, ikke på hvad assistenten gør bagefter. Et tomt gem betyder "udtag for mig" på den gamle side og "lad stå tomt" på den nye, og intet i kaldet skelnede.
- **Rettelse:** Den nye side sender `cleared: true` med en tom trup, og serveren skriver markeringen. Uden flaget er alt som før.
- **Forebyggelse:** `clearedSquad9504.test.js` kører rutens egen kode mod den rigtige tabel og læser med assistentens egen læser. En ny side, der afløser en gammel, skal prøves på virkningen af et gem, ikke kun på kaldet.
