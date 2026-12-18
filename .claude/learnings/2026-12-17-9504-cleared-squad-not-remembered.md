# En ryddet trup kunne ikke gemmes og blev ikke husket (#9504)

- **Symptom:** På den nye planlægningsside var Gem spærret efter Ryd udtagelse ("mangler kaptajn"). Fjern udtagelser under Handlinger kunne gemmes, men assistenten fyldte løbene igen.
- **Årsag:** Siden genbrugte den gamle sides regel, der altid kræver en kaptajn, også uden ryttere. Og et tomt gem satte aldrig `race_entry_clears`; kun Ryd dag/alt gør det, og de knapper findes ikke på den nye side.
- **Hvorfor ikke fanget:** Prøverne så på, at et tomt gem blev sendt, ikke på hvad assistenten gør bagefter. Et tomt gem betyder "udtag for mig" på den gamle side og "lad stå tomt" på den nye, og intet i kaldet skelnede.
- **Rettelse:** Den nye side sender `cleared: true` med en tom trup, og serveren skriver markeringen. Uden flaget er alt som før.
- **Forebyggelse:** `clearedSquad9504.test.js` kører rutens egen kode mod den rigtige tabel og læser med assistentens egen læser. En ny side, der afløser en gammel, skal prøves på virkningen af et gem, ikke kun på kaldet.
- **Fundet i den uafhængige kontrol:** Mærket blev skrevet efter rytterne var slettet, så en fejl midtvejs kunne efterlade en tom trup uden mærke. Og et gammelt mærke kunne stå ved siden af ryttere fra en anden fane, så holdet blev sprunget over ved løbsstart.
- **Rettelse 2:** Mærket skrives FØR gemmet og igen bagefter, og det gælder kun, når truppen er tom. Derfor er et mærke, der bliver stående efter et fejlet gem, uden virkning, og der skal ingen migration til. Alle læsere (løbsstart, gulvplan, Træn nu, visningen) følger samme regel.
- **Forebyggelse 2:** Når to skrivninger hører sammen uden en fælles transaktion, så skriv den harmløse først, og lad læseren afgøre, hvornår den gælder. Prøv både fejl midtvejs og to faner.
- **Anden kontrol:** Mærket blev sendt for ethvert løb, der endte tomt, også når den sidste rytter blot blev flyttet i Sæson eller Fordel ryttere. Så stod løbet tomt, uden at spilleren havde bedt om det.
- **Rettelse 3:** Kun trykket på Ryd udtagelse eller Fjern udtagelser sætter mærket, og det glemmes, når der kommer en rytter i igen. Kan serveren ikke læse mærket, svarer den `cleared: null`, og siderne siger, at det ikke kan ses, i stedet for at lukke eller gætte.
- **Tredje kontrol:** Et mærke, der blev stående efter et fejlet gem, var ikke harmløst: tog spilleren derefter rytterne ud én for én, talte mærket pludselig, og holdet blev hjemme. Et fejlet gem fjerner nu netop de mærker, det selv skrev. "Harmløs lige nu" er ikke nok; spørg, hvad der sker ved næste handling.
- **Fjerde kontrol:** Gik kun svaret tabt, mens databasen havde tømt truppen, blev mærket fjernet, og assistenten kunne fylde løbet. Og skrivningen af mærket havde mistet sine genforsøg, da den skiftede til `ignoreDuplicates`.
- **Rettelse 4:** En fejl betyder ikke, at intet skete. Oprydningen spørger databasen og fjerner kun mærket, hvor der stadig er ryttere; ved tvivl vinder spillerens ønske. Mærket prøves igen ved tabt svar.
- **Forebyggelse 3:** Udled aldrig et ønske af en tilstand ("tom"), når handlingen ("ryd") findes. Prøv hver flade med begge veje til samme tilstand.
- **Femte kontrol:** Samme fejl i browseren: gik svaret på gemmet tabt, gendannede Kassér og Fortryd den gamle trup fra hukommelsen, selvom serveren kunne være tømt.
- **Rettelse 5:** Uden svar (intet svar eller 5xx) er udfaldet ukendt. Siden læser løbet igen, og Kassér og Fortryd henter serverens trup. Kan den ikke hentes, vises en fejl, aldrig den gamle trup.
