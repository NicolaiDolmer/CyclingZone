# Postmortem · 2026-12-27 · Ryttere i den forkerte gruppe i løbsfilmen

## Hvad skete der?
Efter et styrt, eller når et nyt udbrud kørte væk, kunne filmen vise rytteren i den gamle gruppe. Samledes tre eller
flere grupper på samme sted, kunne nogle af rytterne forsvinde fra listen. Resultaterne var rigtige hele tiden.

## Root cause
- Motoren regner et stykke vej ad gangen. En samling eller et split nævner de ryttere, der var i gruppen ved stykkets
  begyndelse, også dem, der er styrtet eller kørt væk imens. Filmen flyttede dem tilbage i den gamle gruppe.
- Filmen tog flere samlinger på samme sted i tilfældig orden. Gik den midterste gruppe først op i den næste, fulgte de
  bageste ryttere ikke med.
- Et styrt på nedkørslen giver en enlig gruppe uden navn. Først når gruppen hentes, siger loggen, hvem der var i den.

## Fix
`backend/lib/raceStory.js`: `settledLists` retter navnelisterne efter det, der skete først på stykket, `ridersUntil` giver
listen, som den var, da hændelsen skete, `orderMergeChains` tager samlinger på samme sted bagfra, og `nameUnnamedSolo`
bruger loggens senere navn. Kan loggen ikke skelne to ryttere, gættes der ikke.
Den første udgave havde to fejl, som en uafhængig kontrol mod motorens egne grupper fandt: en rytter, der kom tilbage efter
styrtet, fulgte ikke med gruppen videre, og et gammelt uheld uden gruppe forskød navnene på de næste. `raceStoryModel.ts` bruger samme orden.
Udbruddets historie og mærkerne læses stadig af den rå log, så de fortsat siger det samme.

## Forhindret-fremover
`raceStory.riderGroups.test.js` har en prøve for hver årsag, og én kører motoren og kræver, at hele feltet er med ved hver
måling, og at ingen er i to grupper.

## Læring
En navneliste i en log er fra et bestemt tidspunkt. Spørg altid, hvilket. Og tæl hele feltet: en rytter for lidt ses ikke,
når man kun kontrollerer de grupper, der er på listen.
En rettelse kan afdække en ældre fejl, som den gamle fejl skjulte. Mål derfor hver etape for sig, ikke kun summen.

## Tillæg 28/12: et samlet felt stod som efter ingen

- **Fejl:** når hele løbet kørte i én gruppe, viste filmen den med et efterslæb, fx "+0:18".
- **Årsag:** hullet regnes jævnt mellem to målinger. Fronten, det var målt til, kunne være hentet eller endnu ikke være kørt. Rettelsen fra #8846 gjaldt kun, når angrebsfilmen var tændt, og en prøve låste den gamle visning som "som i dag".
- **Fundet af:** en uafhængig læser af billedet, ikke af prøverne.
- **Forebyggelse:** reglen ligger nu i `replayGroupsAt`, som filmen og Løbscenteret henter grupperne fra, med en prøve, der først fejlede. Den gamle etapesides "Final 5 km" har sin egen beregning og er ikke rettet; siden vises ikke for spillerne.
- **Første rettelse var for bred:** billedet kan være op til en kilometer gammelt, så feltet "førte" lige efter et angreb. En uafhængig kontrol fandt det på 48 etaper.
