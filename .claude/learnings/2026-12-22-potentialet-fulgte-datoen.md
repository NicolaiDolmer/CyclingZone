# Postmortem · 2026-12-22 · Potentialet fulgte datoen i sæsonen

## Hvad skete der?
En rytters potentiale steg uge for uge gennem sæsonen og faldt igen ved hvert sæsonskifte, uden at spejderen vidste mere. Med gradvis aldring ville prognosen for ryttere på 30 og derover få samme savtak.

## Root cause
Det forventede topniveau lagde altid en hel sæsons træning til, også når sæsonen næsten var slut. Træningen, der allerede stod i evnerne, blev derfor talt med to gange. Prognosen trak den gåede del af næste skiftes fald på forhånd. Det passer, når faldet sker ved skiftet, men tæller dobbelt, når det sker gennem sæsonen.

## Fix
`backend/lib/seasonCourse8810.ts` svarer ét sted på, hvor langt sæsonen er, og om dens fald sker gradvist. Skønnet, skønnets bund og prognosens omregning af skønnet læser alle det samme svar.

## Forhindret-fremover
`backend/lib/seasonCourse8810.test.ts` følger samme rytter dag for dag gennem en sæson og hen over skiftet. Prøven er rød med den gamle regning.

## Læring
Et tal, der skal være konstant, skal prøves over tid, ikke kun på én dag. Og når en beregning senere regnes baglæns et andet sted, skal begge skifte regel samtidig.
