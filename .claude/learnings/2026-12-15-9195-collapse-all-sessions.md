# 2026-12-15 · #9195 · Pilen gjorde intet i "Alle pas"

**Symptom:** På Træning kunne en rytter ikke foldes sammen i "Alle pas". I "Enkel" virkede pilen.

**Rodårsag:** Visningsvalget blev lagt oven på rytterens egen tilstand med et "eller" (`allSessions || open.has(id)`). Trykket ændrede mængden af åbne ryttere, men resultatet var altid sandt, så intet skete på skærmen.

**Fix:** "Alle pas" husker de lukkede ryttere, "Enkel" de åbne. Standard er uændret i begge visninger, og valg af visning nulstiller de lukkede.

**Læring:** Når en visning vender standarden om, skal undtagelserne gemmes, ikke standarden. En test af en fold-knap skal trykke på den i hver visning, ikke kun tjekke starttilstanden.

**Forebyggelse:** `frontend/tests/e2e/9195-collapse-all-sessions.spec.ts` trykker i begge visninger på computer og telefon; den er set rød på den gamle kode.
