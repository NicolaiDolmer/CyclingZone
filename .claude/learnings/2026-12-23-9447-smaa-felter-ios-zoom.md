# Postmortem · 2026-12-23 · iPhone zoomede ind på felter med lille skrift (#9447)

## Hvad skete der?
På iPhone zoomede siden ind, når spilleren trykkede i et felt eller en vælger med skrift under 16 px. PR #9717 rettede de fælles felter, men ca. 40 felter skrevet direkte på siderne var tilbage.

## Root cause
Skriftstørrelsen blev sat på hvert felt for sig (`text-xs`, `text-[12.5px]` osv.). Den fælles `controlClass` havde 16 px på berøringsskærme, men felter uden om den fik den ikke.

## Fix
Én regel i `frontend/src/index.css`: `input`, `select` og `textarea` er 16 px ved `pointer: coarse`. Den står uden for lagene og vinder derfor over skriftklasserne. Hvor der kun er plads til 12 px (Træning, Program), tegner `ui/SmallSelectText.tsx` det valgte oven på feltet, så udseendet er som før, og feltet stadig er 16 px.

## Forhindret-fremover
`frontend/tests/e2e/9447-small-fields.spec.ts` prøver skriftklasserne på alle tre slags felter, måler 12 sider på berøringsskærm og tjekker Træning på 360 px. Den var rød før rettelsen.

## Læring
Et krav til alle felter hører til ét fælles sted, ikke på hvert felt. En måling af bredde og højde fandt ikke de to skønhedsfejl i Træning; det gjorde først billederne på 360 px.

- 1/1-2027: 16 px gjorde felterne i løbets resultatliste (`V6ResultsControls`) bredere, så rækken knækkede til to linjer på en iPad, og listen hoppede 52 px. Rettet med én linje fra 32rem i både rækken og dens pladsholder. Lære: mål også rækker med flere felter for linjeskift, ikke kun for sidelæns rul.
