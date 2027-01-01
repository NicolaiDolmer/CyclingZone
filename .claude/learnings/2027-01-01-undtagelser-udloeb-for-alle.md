# Postmortem · 2027-01-01 · Syv udløbne undtagelser gjorde alle PR'er røde

## Hvad skete der?
Kontrollen af tekstfarver (#5383) havde syv undtagelser med sidste dato 31/12 2026. Fra 1/1 fejlede den på hver PR, der kører de fulde browserprøver, også når PR'en intet havde med farver at gøre. Spillet var ikke berørt.

## Root cause
Farverne blev rettet i oktober og november (#6681, #8433), men undtagelserne blev liggende. Kontrollen fortæller, når en undtagelse for et sted på en side ikke bruges mere, men ikke når et farvepar ikke bruges mere.

## Fix
`frontend/tests/e2e/lib/text-overflow-allowlist.js`: de syv poster er slettet. Ingen af farveparrene findes længere, så kontrollen er nu uden undtagelser.

## Læring
Retter man noget, der står på en liste over undtagelser, slettes posten i samme PR. En udløbsdato på en delt prøve rammer alle på én gang, så den er ikke en påmindelse, men et stop.
