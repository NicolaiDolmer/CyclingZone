# Beta-flip uden roadmap-tekst gjorde main rød (18/12)

**Hvad:** `keyboard-shortcuts-6915` blev sat til `state: beta` i FEATURE_REGISTRY (6c73748) uden `roadmap_en`/`roadmap_da`. `feature-registry-roadmap-check` og `tone-em-dash` blev røde på main og alle PR'er, og toget stod stille.

**Rodårsag:** Registret blev rettet direkte på main uden at køre `node scripts/feature-registry-roadmap-check.mjs` først.

**Forebyggelse:** Før ethvert state-flip til beta/live i registret: kør roadmap-tjekket lokalt, og hent ejer-godkendt roadmap-tekst i samme skridt (genbrug patch notens ordlyd). Rettet i f0bbb4b.

## Opfølger 19/12: flag på switched_on-note låste toget i 16 timer

**Hvad:** Patch noten for #9307 fik `flag: smart_signup_placement_enabled`. Ved nummerering (161d336, 7.652) fejlede `patchNotes.test.js` ("flag skal stå i PLAYER_VISIBLE_FLAG_KEYS"). Main-CI blev rød, og auto-toget låste alle merges fra 00:27 til 17:00.

**Rodårsag:** `check-patch-notes-version.js` godtager ethvert flag på et pending-fragment, men `patchNotes.test.js` (kun i main-CI efter nummerering) kræver et spiller-synligt stadie-flag. Fejlen viste sig først efter push.

**Forebyggelse:** Ved nyt pending-fragment køres også `node --test frontend/src/lib/patchNotes.test.js`. `flag` sættes kun på `beta`-noter eller når nøglen står i `backend/lib/stageFlagCatalog.js` PLAYER_VISIBLE_FLAG_KEYS. Rettet i e5e0013.
