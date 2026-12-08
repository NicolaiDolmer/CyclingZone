# Push gik igennem trods roed test, fordi kaeden testede grep og ikke testen (8/12, #9289)

**Hvad skete:** `node --test scripts/wave-policy.test.mjs | grep -E "^ℹ (pass|fail)" && git commit ... && git push`.
Testen fejlede (1 fail), men grep fandt linjen og returnerede 0, saa kaeden committede og pushede `6ee46fcb3` til main
med en roed test. Rettet 6 min senere i `8ba2540a8`.

**Rodaarsag:** exit-koden i en pipe er den SIDSTE kommandos (grep), ikke testens. `PREFLIGHT_SKIP` fjernede samtidig det
lag, der ellers ville have fanget det. Testen laaser desuden `wave-capacity.json`s indhold, saa en kapacitetsaendring
skal altid foelges af testen.

**Regel:** kaed aldrig commit/push efter en pipe til grep/tail/head. Koer testen alene (`node --test X && git commit`),
eller brug `set -o pipefail`. Brug kun `PREFLIGHT_SKIP`, naar testen for netop de aendrede filer er set groen
som selvstaendig kommando.
