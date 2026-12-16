# Merge-toget stolede på PR'er udefra

**Symptom:** ingen hændelse. Fundet 16/12 af en uafhængig gennemgang af #9375. Repoet har aldrig haft en PR fra en fork.

**Årsag:** toget klassificerer ud fra filer, titel, body, labels og forfatternavn. Det spurgte aldrig, om PR'en kom fra en fork. Kun repoets egne grene var tænkt ind.

**Rettelse:** en PR fra en fork, eller med ukendt oprindelse, er altid ejer-go (`requireOwnerForForks` i `scripts/merge-autotrain.mjs`).

**Forebyggelse:** test med både en docs-PR og en falsk Dependabot-PR. Regel: i et offentligt repo er titel, body og forfatternavn aldrig bevis for, hvem der har lavet noget.
