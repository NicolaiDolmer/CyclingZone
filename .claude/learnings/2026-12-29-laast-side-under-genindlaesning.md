# Et valg kunne forsvinde, mens siden genindlæste sig selv (#10001)

- **Hvad skete der:** fra en automatisk genindlæsning gik i gang, til den nye side var der, kunne den gamle stadig bruges. Et valg i det vindue forsvandt uden besked.
- **Hvorfor:** porten (`reloadGate.js`) spørger om ugemt arbejde lige før genindlæsningen, men ingen dækkede tiden bagefter.
- **Rettelsen:** `reloadLock.ts` låser siden i vinduet og slipper den selv efter 5 sekunder. Filer hentet på forhånd (`preload()`) genindlæser ikke længere siden.
- **Fremover:** `inert` er ikke nok i Safari. Et felt, der allerede har markøren, tager stadig imod taster. Prøv altid en lås med tastatur i WebKit, ikke kun med tryk.
- **Fremover:** i Chrome flytter `inert` selv markøren, så et felt, der gemmer ved `blur`, gemte et halvt tal (træthedsgrænsen 8 i stedet for 85). Fundet i gennemlæsningen, før det nåede spillerne. Prøv en lås på et ægte felt, der gemmer ved `blur`.
