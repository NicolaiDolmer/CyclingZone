# 2026-12-05: dublet-patch-note for gemte filtre (#9200)

**Hvad skete:** Roadmap-gennemgangen 5/12 meldte, at "gemte filtre på alle enheder" (#9116) manglede en patch note. Ejeren valgte "Leveret + patch note nu", og jeg skrev et fragment og fik ejerens merge. CI (`patch-notes-v2.test.ts`) fejlede, fordi den samme titel "Saved filters follow your account" allerede var udgivet i `patchNotes.js`.

**Rodårsag:** Påstanden "mangler patch note" byggede på PR-bodyen for #9125 og blev ikke tjekket mod de udgivne noter. Gennemgangen havde endda konkluderet, at der ingen patch notes manglede fra 25/11 til 5/12.

**Forebyggelse:** Før en patch note skrives til en leveret funktion, skal du søge i `frontend/src/data/patchNotes.js` og `pending/` efter funktionens nøgleord (EN og DA). Testen `ventende fragmenter i pending/ udsendes aldrig til spillerne` fanger dubletter med samme titel, men ikke med en anden titel. Søg derfor altid selv.

**Bonus:** Et nyt `help.json`-afsnit skal også registreres i `HelpPage.jsx` blocks, ellers fejler `HelpPage.sectionBlocks.test.js`.
