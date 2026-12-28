# Postmortem · 2026-12-27 · Årsmødet glemte sidste sæsons placering ved fokusskift

## Hvad skete der?
Første forslag til bestyrelsesplanen blev regnet på slutstillingen. Skiftede manageren fokus efter sæsonstart, blev målene regnet om uden den. Nr. 6 eller lavere fik målet én plads hårdere, nr. 1-2 én plads lettere, og nr. 3-5 mærkede intet.

## Root cause
`boardMandateMeeting.js` hentede den nyeste række i `season_standings` uden at se på sæsonen. Efter skiftet er det den nye sæsons tomme række. Op- og nedrykkere fik også den nye division, mens første forslag brugte den gamle.

## Fix
`boardGoalBasis.js`: første forslag gemmer sin placering og division i planens `source.goal_basis`, og alle omregninger bruger det. Planer uden gemt grundlag slår sæsonen før planens egen op. Kan den ikke læses, gemmes intet nyt mål.

## Forhindret-fremover
`boardGoalBasis9950.test.js` sammenligner hver omregning med det, sæsonskiftet selv ville foreslå: tom ny stilling, midt i sæsonen, op- og nedrykker, nyt hold og hjemvendt hold. Reglen står i `docs/BOARD_RULES.md`.

## Læring
Prøven fra #9545 sammenlignede de samme to veje, men gav dem den samme stilling. "Nyeste række" er ikke "seneste sæson": når noget regnes om, skal grundlaget følge med fra første gang.
