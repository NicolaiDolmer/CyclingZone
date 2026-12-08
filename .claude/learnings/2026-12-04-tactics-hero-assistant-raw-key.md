# 2026-12-04: Taktiklinjen viste rå nøgle "hero.assistant" (#9128)

**Symptom:** Løbshovedet (v6, live for alle siden 21/11) viste "Locks in … · hero.assistant" i stedet for "3 riders ride the assistant's plan".

**Rodårsag:** `tactics.json` havde `hero.assistant_one`/`hero.assistant_other`. Appen kører i18next-icu, og med ICU slår i18next ikke `_one`/`_other`-suffikser op. `t("hero.assistant", { count })` fandt derfor ingen nøgle. Samme fejlklasse ramte #9116 samme dag.

**Hvorfor slap det igennem:** Ingen guard tjekkede suffiks-nøgler. Key-parity sammenligner kun sprogene med hinanden, og alle 5 sprog havde samme fejl.

**Forebyggelse:** `scripts/i18n-check-plural-suffix.mjs` i `check:i18n` fejler på enhver `_one`/`_other`-nøgle (og `_zero/_two/_few/_many`, når en `_one`/`_other`-søskende findes). Flertal skrives som én ICU-nøgle: `{count, plural, one {# rider} other {# riders}}`.
