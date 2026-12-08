# 2026-12-07 · bootstrap på en ny PC (NDOLMERPC) fejlede flere steder (Refs #9263, PR #9275)

**Symptom:** På en frisk PC uden secrets fejlede `verify-local.ps1` med "supabaseUrl is required" i 29 backend-testfiler. Bootstrap som enkeltfil manglede `lib/cross-pc-env.ps1`, Node-versionen passede ikke med kravet `>=24 <25`, og ExecutionPolicy stoppede 5.1-kommandoer.

**Rodårsag:** Scripts og tests var kun prøvet på maskiner, der allerede havde secrets og en fuld checkout. CI satte dummy-værdier, men det gjorde den lokale verify-kæde ikke.

**Rettelse (236a90ae4):** verify-local sætter samme dummies som ci.yml, men kun når de mangler. Bootstrap henter lib fra repoets main, når den mangler, installerer Node 24 via winget og sluger kun ExecutionPolicyOverride.

**Forebyggelse:** Nye ops-scripts testes på en ren profil, eller i det mindste uden `.env`, før de kaldes "ny PC-klar". Opfølgning (P2): en ældre PC med `OpenJS.NodeJS.LTS` kan få Node 24 installeret oveni, og et fejlet Set-ExecutionPolicy i 5.1 logger alligevel `[ok]`.
