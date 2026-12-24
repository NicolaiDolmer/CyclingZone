# Railway: deploy backenden fra GHCR-image (#7034)

**Status:** imaget bygges og pushes af `.github/workflows/backend-image.yml`. Railway-servicen bygger stadig selv fra GitHub. **Produktionsskiftet sker efter 11/12 i et vindue uden migrationer og først på ejerens ordrette «kør».**

## Hvorfor

Railway pausede alle builds fra 21/10 (sikkerhedshændelse, #7029). Backenden kørte videre, men ingen rettelse kunne komme ud. Når GitHub bygger imaget, skal Railway kun hente og starte det. Det rammer ikke de builders, der var nede.

## Hvad findes nu

| Del | Hvor |
|---|---|
| Dockerfile | `backend/Dockerfile.ghcr` (hedder ikke `Dockerfile`, så Railway ikke skifter builder af sig selv) |
| Workflow | `.github/workflows/backend-image.yml`: PR = byg + røgtest, main = byg + røgtest + push. Manuel dispatch med `publish_rehearsal=true` på prøvebranch publicerer kun commit-tagget. |
| Tags | `ghcr.io/nicolaidolmer/cyclingzone-backend:<commit-sha>` og `:main` |
| Deploy-reference | `ghcr.io/nicolaidolmer/cyclingzone-backend@sha256:<digest>` fra den succesfulde kørsels job summary. |
| Røgtest | Node-version = `engines.node`, hele runtime-modulgrafen loader uden devDependencies, kører som brugeren `node` |

## Prøvekørsel på separat Railway-service

1. Kør **Backend image** manuelt på prøvebranchen med `publish_rehearsal=true`. Workflowet bygger og røgtester én gang og pusher kun `:<commit-sha>`. Kopiér den digest-pinnede **Deploy-reference** fra job summary.
2. Notér kandidatens commit-SHA og deploy-reference samt den foregående publicerede references SHA og digest. Giv den separate stagingservice testværdier, så den kan boote uden adgang til produktionsdatabasen, og sæt healthcheck til `/health`.
3. Deploy kandidatens `ghcr.io/nicolaidolmer/cyclingzone-backend@sha256:<digest>`. Bekræft, at Railway rapporterer det valgte digest og en succesfuld deployment med healthcheck.
4. Skift prøveservicen til den foregående digest-pinnede reference. Bekræft succes og healthcheck igen. Gem beviset på #7034 før et produktionsskift.

## Skiftet (ejer-go pr. skridt)

1. **Gør pakken offentlig** (GitHub → Packages → `cyclingzone-backend` → Package settings → Change visibility → Public). Koden er i forvejen offentligt læsbar, og imaget indeholder ingen hemmeligheder (de kommer som miljøvariabler ved runtime). En offentlig pakke kræver ingen registry-adgangskode i Railway. Det betyder noget her, fordi Railways hændelse også omfattede private registry-credentials. Alternativet er en privat pakke med et GitHub-token i Railway, som skal roteres. *Ikke verificeret:* om Railway-planen tillader private registries.
2. **Forbered Railway-rollback.** Notér ID og commit for den aktive, succesfulde deployment samt den nuværende kilde og root `/backend`. Bekræft, at Railway kan gendanne deploymentet fra sit bevarede image inden for planens retention. Udsæt skiftet, hvis den rollback-vej mangler. [Railway Deployment Actions](https://docs.railway.com/deployments/deployment-actions)
3. **Vælg en publiceret commit fra `main`.** Tag commit-SHA og deploy-reference fra samme succesfulde **Backend image**-kørsel. En branch-prøve kan også publicere commit-tags. Tjek afstamningen, før du bruger referencen:

   ```bash
   # Sæt SHA til commit-SHA'en fra kørslen.
   git fetch origin refs/heads/main:refs/remotes/origin/main &&
     git merge-base --is-ancestor "$SHA" origin/main
   ```

   Fortsæt kun ved exitkode 0. Sæt **Railway → service CyclingZone → Settings → Source → Docker Image** til `ghcr.io/nicolaidolmer/cyclingzone-backend@sha256:<digest>` fra job summary. **Første skift kan også udrulle backend-kode, der ikke har været deployet siden Railway-pausen.** Verificér efter skridt 5.
4. **Sæt deploy-indstillingerne manuelt.** `backend/railway.json` læses ikke, når kilden er et image:
   - Healthcheck path `/health`, timeout 60 s
   - Draining 150 s (skal være længere end `SHUTDOWN_TIMEOUT_MS` = 120 s i `server.js`, #4150)
   - Start command: tom (imagets `CMD` er `node --import ./instrument.mjs server.js`)
   - Miljøvariabler: uændrede (de hører til servicen, ikke kilden). `RAILWAY_GIT_COMMIT_SHA` findes ikke ved image-kilde; imaget sætter i stedet `SENTRY_RELEASE` til commit-SHA'en, så Sentry stadig kan knytte fejl til en commit. Sæt ikke `SENTRY_RELEASE` på servicen, så overskrives imagets værdi.
   - Node-versionen er den samme: imaget er låst på version og digest i `backend/Dockerfile.ghcr`, og Railways eget build følger `engines` i `backend/package.json`. `scripts/check-node-security-release.test.mjs` holder dem ens.
5. **Deploy og verificér:** `/health` 200, Sentry uden nye fejl de første 15 min, næste etape-tick afvikles, cron-logs i Railway viser normal start.
6. **Rollback i Railway:** Vælg den noterede deployment under **Service → Deployments → ⋯ → Rollback**. Railway gendanner det bevarede image uden et nyt Railway-build. Bekræft `/health` og den aktive deployment. Ved senere image-deploys kan et tidligere verificeret produktionsdigest også bruges. GitHub-kilden og `/backend` er fallback, når Railway-builds igen er tilgængelige.

## Efter skiftet (separat ejer-go)

Sæt ved fremtidige manuelle deploys kilde til den verificerede digest-reference og følg skridt 3–5. Et eventuelt senere deploy-trin i GitHub Actions skal bruge digestet fra det testede push og følger særskilt ejer-go.

Merge-køens deploy-verify (`deploy-verify.yml`) matcher Railways deployment mod commit-SHA. Efter skiftet skal verifikationen kunne slå den observerede digest-reference op til commit-SHA'en i den succesfulde build. Tjek det ved første merge efter skiftet.
