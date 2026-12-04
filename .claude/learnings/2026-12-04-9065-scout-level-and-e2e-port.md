# #9065 · Scout-knappen stod ved scoutede og egne ryttere

- **Symptom (prod):** "Scout" blev vist ved alle scoutede ryttere og ved egne ryttere.
- **Rodårsag:** når `potential_estimate_display` er tændt, returnerer `/scouting/estimates` view-estimater (`potentialView`) uden `level`. Komponenten læste `estimate.level ?? 0` og troede derfor, at alle var uscoutede.
- **Fix (#9104, 899b352f):** niveauet falder tilbage til `/scouting/me` via `useScouting().levelFor`. Egne ryttere og ryttere på maks-niveau får ingen knap. Preview-mocken gengiver nu prod-formen, så mock-billeder ikke viser den gamle gren.
- **Forebyggelse:** mocks skal spejle prod-flagets svarform. Et billede fra en mock med `level` beviste den forkerte gren (01g).
- **Lokal e2e:** `webServer` bygger først og kan overskride 180 s på en belastet maskine. Byg selv med e2e-env (`VITE_E2E=1` m.fl.), start `npm run preview:e2e -- --port <fri>`, og kør med `PW_PORT=<fri>`. En port, som en anden worktree holder, stoppes af FALSE-GREEN-GUARD; vælg en anden port.
