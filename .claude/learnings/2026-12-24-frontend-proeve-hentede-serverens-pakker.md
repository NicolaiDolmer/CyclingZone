# Frontends typetjek fejlede kun på GitHub, fordi en prøve hentede serverkode (#8931)

**Symptom:** `frontend-build` var rød på #9792 med "Cannot find module 'express'". Lokalt var typetjekket grønt.

**Rodårsag:** `youthSeatNotice8931.test.ts` hentede `backend/lib/youthSeatNotice.ts`, som henter `notificationService.js` og derfra `spoilerShield7859.ts` med `express`. Frontend-jobbet installerer ikke serverens pakker. Lokalt findes `backend/node_modules`, så fejlen ses ikke.

**Rettelse:** Teksten ligger i `youthSeatNoticeText.ts` uden afsendelsen. Prøven læser kun den.

**Forebyggelse:** En frontend-prøve må kun hente serverfiler, der ikke når en serverpakke. Prøv det i en kopi uden `backend/node_modules`: `git archive HEAD backend frontend scripts docs/app`, genvej til frontends pakker, og kør `tsc -p tsconfig.json`.
