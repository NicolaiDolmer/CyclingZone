# Beta-flip uden roadmap-tekst gjorde main rød (18/12)

**Hvad:** `keyboard-shortcuts-6915` blev sat til `state: beta` i FEATURE_REGISTRY (6c73748) uden `roadmap_en`/`roadmap_da`. `feature-registry-roadmap-check` og `tone-em-dash` blev røde på main og alle PR'er, og toget stod stille.

**Rodårsag:** Registret blev rettet direkte på main uden at køre `node scripts/feature-registry-roadmap-check.mjs` først.

**Forebyggelse:** Før ethvert state-flip til beta/live i registret: kør roadmap-tjekket lokalt, og hent ejer-godkendt roadmap-tekst i samme skridt (genbrug patch notens ordlyd). Rettet i f0bbb4b.
