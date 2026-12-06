# 2026-12-05: patch note med flag gjorde main rød (#9197 → #9219)

**Hvad skete:** Patch note 7.597 (#3854, spejdere) bar `"flag": "scout_per_staff_3854"`, men nøglen stod ikke i `PLAYER_VISIBLE_FLAG_KEYS` (backend/lib/stageFlagCatalog.js). `patchNotes.test.js` fejlede på main efter merge, toget låste, og alle åbne PR'er blev røde på frontend-build i ca. 3 timer.

**Rodårsag:** En docs-PR med kun et patch-note-fragment kører ikke den fulde frontend-unit-suite på samme måde som en kode-PR, og fragmentet blev først nummereret (og fik sit flag sat i patchNotes.js) på main. Der findes ingen gate, der tjekker et fragments flag mod allowlisten FØR merge.

**Rettelse:** #9219 (339e3205): nøglen er tilføjet i `PLAYER_VISIBLE_FLAG_KEYS` og `PLAYER_VISIBLE_BINARY_FLAG_KEYS` (motoren læser binært), i `featureFlagsApi.test.js`, og i preview-mocken `frontend/src/preview/betaAccessMock.js` (HelpPage.flagGates.test.js kræver spejling, fanget af uafhængigt review).

**Forebyggelse:** Når en patch note får `flag`, skal nøglen samme PR stå i backend-allowlisten, den binære liste hvis motoren læser binært, featureFlagsApi-testens forventede objekter og preview-mocken. Kør `node --test src/lib/patchNotes.test.js src/pages/HelpPage.flagGates.test.js` i frontend før push. Opfølgning: et fragment-tjek i pending/-gaten, der validerer `flag` mod allowlisten.
