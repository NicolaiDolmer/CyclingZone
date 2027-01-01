# En hjælper, der kører alt ud for sig selv, talte med som jager (2026-12-31, #6912)

**Hvad:** Udbrudsreglerne regnede en hjælper med opgaven "alt ud" med blandt dem, der kan køre forrest for holdet. Han betaler ikke for det arbejde, så holdet jagede gratis. Fundet i en gennemgang, før kontakten var tændt; ingen spillere har mærket det.

**Årsag:** Reglen spurgte om rytterens rolle, men ikke om prisen for hans opgave.

**Forebyggelse:** Spørg altid prisfunktionen (`helperCostMultiplier`), når en rytter kan sættes til arbejde. Er prisen nul, kan han ikke bruges. Prøven i `frontWork6912.test.ts` fejler uden rettelsen.
