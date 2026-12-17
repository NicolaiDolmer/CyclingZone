# Postmortem · 2026-12-17 · Søgning i Stillingen gav forkert placering (#9493)

## Hvad skete der?
Søgte man på et hold i Stillingen, blev det vist med placeringen i søgeresultatet. Nr. 5 stod som nr. 1 med Fører-mærke og guldtone.

## Root cause
`StandingsPage.jsx` filtrerede listen med søgningen først og brugte derefter rækkens plads i den viste liste (`i + 1`, `i === 0`) som placering og fører.

## Fix
Placeringen slås op i `rankIndexByTeam`, som bygges af hele listen før søgningen. Navnecelle, rækkens tone og førerskiftets puls bruger samme kilde.

## Forhindret-fremover
Browsertest i `standings-gold-leader.spec.js`: søg på nr. 5 og se 5 uden Fører-mærke, søg på føreren og se 1. Den fejlede på den gamle kode på computer, Chromium-telefon og WebKit-telefon.

## Læring
En rækkes plads i en vist liste er ikke en placering. Er listen filtreret eller kan sorteres, skal placeringen beregnes på hele listen først. Fejlen blev fundet af en uafhængig kontrol af #9446, ikke af en test.

## Samme fejl et andet sted
Kontrollen af rettelsen fandt den samme fejl i `RiderRankingsPage.jsx`. Den er rettet i samme PR med egen browsertest, og Trupstyrke har fået sin. Når en fejlklasse findes, søges den på alle sider, før rettelsen kaldes færdig.
