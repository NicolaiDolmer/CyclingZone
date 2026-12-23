# Postmortem · 2026-12-23 · Boksen om sæsonskiftet lovede noget andet end spillet

## Hvad skete der?
Boksen "Hvad ændrer sig ved sæsonskiftet" sagde, at træthed går til 0, at skader ikke nulstilles, at løbene starter dagen efter skiftet, og at rytterværdier opdateres søndag. Intet af det passede længere.

## Root cause
Reglerne for starttræthed, skader og værdier blev ændret, og Hjælp fulgte med. Den korte udgave i `races.json` (`seasonView.changeover`) er en kopi af de samme regler, og ingen prøve bandt den til dem.

## Fix
Teksten er rettet på fem sprog. Datoen for første løb står ikke længere som en regel; boksen henviser til kalenderen.

## Forhindret-fremover
`backend/lib/seasonFatigueReset.test.js` fejler, hvis tallet i boksen ikke er `SEASON_START_FATIGUE`. De øvrige linjer er uden tal og har ingen prøve.

## Læring
En regel, der står to steder, skal have ét sted, der bestemmer, eller en prøve, der sammenligner. Søg efter alle kopier af teksten, når en regel ændres.
