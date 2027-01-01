# Postmortem · 2026-12-31 · Et valgt sted var ikke der, hvor motoren skifter

## Hvad skete der?
"Vælg hvornår" (slukket) viste toppe og de sidste 10 km ved rutens egne kilometer. På nogle etaper skifter motoren et andet sted, og på nogle få falder to steder sammen, så opgaven imellem aldrig blev kørt.

## Root cause
Motoren skifter kun opgave ved en grænse mellem to af rutens stykker. Siden regnede selv stedet ud fra toppen og kendte ikke grænserne. En top inde i brosten eller grus og 10 km-grænsen inde i en nedkørsel er ikke grænser.

## Fix
Serveren udleder stederne af motorens egen rute (`backend/lib/stageSwitchPlaces7417.ts`) og sender dem til siden. Motoren er uændret. To steder med samme skift er ét.

## Forhindret-fremover
Prøven i `stageSwitchPlaces7417.test.ts` kører hvert sted gennem motorens egen etapeplan og kræver, at skiftet sker ved den viste kilometer.

## Læring
Viser siden noget, motoren afgør, skal svaret komme fra motorens egen kode. En kopi af reglen på siden er rigtig på de fleste ruter og forkert på resten.
