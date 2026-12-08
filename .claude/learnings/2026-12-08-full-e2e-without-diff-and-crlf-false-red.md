# Fuld e2e uden diff + falsk roed unit-test fra CRLF (8/12, #9289)

**Hvad skete:** Codex fik spor 4 (#9176, saarbarhed). Fixet var allerede paa main via #9178, saa opgaven var kun en
verifikation. Codex koerte alligevel TIER FULL og bad om lov til at bygge og koere hele Playwright-suiten (3 projekter,
2.748 tests) mens 3 andre sessioner byggede paa samme maskine (CPU 97-100 % ved 4 sessioner). Undervejs fejlede
`planning9245.test.ts` to gange i to forskellige sessioner, fordi testen leder efter `"\n}\n"` i `RouteProfile.tsx`,
og Windows-checkoutet (core.autocrlf=true) gav filen CRLF.

**Rodaarsag:**
1. Reglen "E2E FULD = frontend/i18n-PR'er" stod kun i prosa (AI_OPS_REFERENCE). Ingen gate skelnede "verificér at
   main er god" fra "verificér min aendring". Uden diff tester suiten kun det, CI allerede har testet.
2. `.gitattributes` laaste LF for enkelte filer (#3570, #3665, #4734, #5142), men ikke for kildekode som klasse.
   Femte bid af samme fejlklasse.

**Permanent rettelse (PR'en med denne fil):**
- `frontend/playwright.noDiffGate.ts`: `playwright.config.js` stopper en fuld lokal suite, naar intet under
  `frontend/` afviger fra origin/main. CI, maalrettede specs og `E2E_ALLOW_NO_DIFF=1` gaar igennem; git-fejl er
  fail-open. Test: `playwright.noDiffGate.test.ts`.
- `.gitattributes`: `*.ts/*.tsx/*.js/*.jsx/*.mjs/*.cjs/*.json/*.sql/*.css text eol=lf`. Indekset havde 0 CRLF-filer
  for disse, undtagen `backend/lib/raceStageRoles.js` og `backend/lib/trainingDateSpans.js` (ligger med CRLF), som
  er undtaget med `-text`, til spor 1's PR #9298 er merget; derefter normaliseres de i egen PR.
- AI_OPS_REFERENCE: "Tier foelger diffen, ikke opgaven".

**Regel fremover:** ingen diff = ingen testsuite. En verifikationsopgave koerer kun det, der beviser paastanden.
