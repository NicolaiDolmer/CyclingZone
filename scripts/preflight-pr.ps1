# preflight-pr.ps1 — kør CI's billige vagter LOKALT før push/PR.
#
# Baggrund (3/8 nat-batch): 4 PRs fejlede i CI på vagter der kunne være fanget
# lokalt på under et minut (tone-em-dash i player-copy, swallowed-catch-guard,
# dropped-supabase-error-guard). Hver miss koster en fuld CI-runde (~15-20 min)
# + en ekstra worker-runde. Dette script spejler de vagter i én kommando.
#
# Brug (fra repo-/worktree-rod):
#   pwsh -File scripts/preflight-pr.ps1
#
# Dækker IKKE: backend-/frontend-tests og playwright (kør dem separat, de er
# tunge), CodeRabbit, samt check-verification (PR-body-regel: mindst én "- [x]"
# i Brugerverifikation-sektionen ELLER label docs-only/backend-only).
# Husk også: ingen em-dash i PR-bodies og issue-kommentarer (samme tone-regel).

param(
  [string] $PrTitle = "",
  [string] $PrBodyFile = ""
)

$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "lib/verify-entry.ps1")
if (Test-AutomaticVerifyLock) {
  $pwsh = (Get-Command pwsh -CommandType Application | Select-Object -First 1).Source
  $scriptArgs = @()
  if ($PrTitle) { $scriptArgs += @("-PrTitle", $PrTitle) }
  if ($PrBodyFile) { $scriptArgs += @("-PrBodyFile", $PrBodyFile) }
  & $pwsh -NoProfile -File (Join-Path $PSScriptRoot "verify-lock.ps1") -Automatic -Label "preflight-pr" -- $pwsh -NoProfile -File $PSCommandPath @scriptArgs
  exit $LASTEXITCODE
}
$root = (& git rev-parse --show-toplevel).Trim()
Push-Location $root
$failed = @()
try {
  Write-Host "== PR-evidence: Refs, production effect, UI screenshots, migration settings ==" -ForegroundColor Cyan
  node --test scripts/check-pr-delivery.test.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "pr-delivery-tests" }
  node scripts/check-pr-delivery.mjs "$PrTitle" "$PrBodyFile"
  if ($LASTEXITCODE -ne 0) { $failed += "pr-delivery" }

  Write-Host "== check:i18n (keys/ICU/duplicates + tone-em-dash i player-copy) ==" -ForegroundColor Cyan
  npm run check:i18n
  if ($LASTEXITCODE -ne 0) { $failed += "check:i18n" }

  Write-Host "== swallowed-catch-guard ==" -ForegroundColor Cyan
  node scripts/lint-swallowed-catches.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "swallowed-catch-guard" }

  Write-Host "== dropped-supabase-error-guard ==" -ForegroundColor Cyan
  node scripts/lint-dropped-supabase-error.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "dropped-supabase-error-guard" }

  # CI's job "dropped-supabase-error-guard" kører TO scripts; preflight kørte kun det første,
  # så preflight kunne melde grønt mens netop det jobnavn fejlede i CI (bidt på PR #3599).
  # Søsterguarden (#2974) rammer fire-and-forget-mutationer uden `data`-binding, som den
  # første guard per design er blind for.
  Write-Host "== unchecked-supabase-mutation-guard (#2974, samme CI-job) ==" -ForegroundColor Cyan
  node scripts/lint-unchecked-supabase-mutation.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "unchecked-supabase-mutation-guard" }

  # fetch() rejecter ved netvaerksudfald: et bart `await fetch` efter setLoading(true)
  # springer oprydningen over og laaser knappen i "Gemmer...". Ratchet pr. fil (#3628).
  Write-Host "== unguarded-fetch-guard (await fetch uden try/catch i frontend, #3628) ==" -ForegroundColor Cyan
  node scripts/lint-unguarded-fetch-in-handler.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "unguarded-fetch-guard" }

  Write-Host "== pagination-guard (PostgREST 1000-row cap, #3331) ==" -ForegroundColor Cyan
  node scripts/lint-pagination-guard.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "pagination-guard" }

  Write-Host "== fetchallrows-order-guard (fetchAllRows(...) missing .order(), #3391) ==" -ForegroundColor Cyan
  node scripts/check-fetchallrows-order.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "fetchallrows-order-guard" }

  Write-Host "== locale-compare-guard (localeCompare uden sprog i motor/race*, #1857) ==" -ForegroundColor Cyan
  node scripts/check-locale-compare.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "locale-compare-guard" }

  Write-Host "== maybesingle-unique-scope-guard (.maybeSingle() uden fuldt UNIQUE-scope, #4496) ==" -ForegroundColor Cyan
  node scripts/check-maybesingle-unique-scope.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "maybesingle-unique-scope-guard" }

  Write-Host "== schema-column-guard (select mod ukendt kolonne, #3586) ==" -ForegroundColor Cyan
  node scripts/lint-schema-columns.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "schema-column-guard" }

  # WARN, ikke FAIL — refresh kraever infisical+prod-adgang, som preflight ikke
  # har, og som ikke skal blokere en usaerlig PR (#4142).
  Write-Host "== schema-snapshot-staleness (migrationer nyere end snapshot, #4142) ==" -ForegroundColor Cyan
  node scripts/check-schema-snapshot-staleness.mjs

  # WARN, ikke FAIL — samme grund som ovenfor: refresh af database.types.ts
  # kraever `npm run types:gen` (Supabase-projekt-login), som preflight ikke
  # har og ikke skal blokere paa (#4326).
  Write-Host "== database-types-drift (schema-snapshot.json vs database.types.ts, #4326) ==" -ForegroundColor Cyan
  node scripts/check-database-types-drift.mjs

  # FAIL, i modsaetning til de to ovenfor: dette er et rent fil-tjek uden
  # DB-adgang. Backup-relationer maa ikke sive tilbage i de genererede typer
  # efter en `npm run types:gen` uden strip-trinnet (#4333).
  Write-Host "== backup-tables-out-of-types (backup-relationer i database.types.ts, #4333) ==" -ForegroundColor Cyan
  node scripts/strip-backup-tables-from-types.mjs --check
  if ($LASTEXITCODE -ne 0) { $failed += "backup-tables-out-of-types" }

  Write-Host "== constraint-form-guard (drop/recreate der taber DEFERRABLE, #4163) ==" -ForegroundColor Cyan
  node scripts/lint-constraint-form.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "constraint-form-guard" }

  # Begge koerer ubetinget paa HELE database/*.sql (samme spaend som
  # constraint-form-guard ovenfor), ikke kun aendrede filer — de er kun
  # lint-staged pre-commit-hooks i dag, som --no-verify kan omgaa (#4943:
  # netop den slags miss lod en INSERT-aritetsfejl (4 kolonner, 3 vaerdier)
  # naa main og roede auto-migrate.yml).
  Write-Host "== sql-string-lint (unescaped apostrof i SQL-strenge, #639) ==" -ForegroundColor Cyan
  node scripts/lint-sql-strings.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "sql-string-lint" }

  Write-Host "== sql-insert-arity-guard (INSERT-kolonner vs. VALUES-vaerdier, #4943) ==" -ForegroundColor Cyan
  node scripts/lint-sql-insert-arity.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "sql-insert-arity-guard" }

  # #2858: CI-vagten koerer kun paa AENDREDE SQL-filer (hele database/ har historiske
  # fund der ikke afspejler live-tilstanden, se scriptets header) - spejler samme
  # afgraensning her, ellers fanger preflight ikke det CI faktisk spaerrer paa.
  # origin/main skal vaere fetchet for at diffen er retvisende (samme forudsaetning
  # som resten af scriptet, der antager en frisk `git fetch origin`).
  Write-Host "== secdef-revoke-lint (SECURITY DEFINER uden REVOKE i aendrede SQL-filer, #2858) ==" -ForegroundColor Cyan
  $changedSql = @()
  try {
    $diffOutput = & git --no-pager diff --name-only origin/main...HEAD -- database 2>$null
    if ($LASTEXITCODE -eq 0 -and $diffOutput) {
      $changedSql = @($diffOutput | Where-Object { $_ -match '\.sql$' -and (Test-Path $_) })
    }
  } catch {
    # git diff kan fejle hvis origin/main ikke findes lokalt - spring tjekket over
    # i stedet for at fejle preflight paa git-infrastruktur.
  }
  if ($changedSql.Count -gt 0) {
    node scripts/check-secdef-revoke-lint.mjs $changedSql
    if ($LASTEXITCODE -ne 0) { $failed += "secdef-revoke-lint" }
  } else {
    Write-Host "  (ingen aendrede .sql-filer mod origin/main - sprunget over)" -ForegroundColor DarkGray
  }

  Write-Host "== workflow-output-guard (vagt der gaar groen uden at maale, #4463) ==" -ForegroundColor Cyan
  node scripts/lint-workflow-output-masking.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "workflow-output-guard" }

  # #5143 (naer-haendelse 11/9): advarsel, IKKE fail - en aendret package-lock.json
  # er lovlig, men koeres denne PR i et worktree hvor node_modules stadig er en
  # junction til den delte cache, boer lanen have brugt
  # `scripts/new-worktree.ps1 -OwnNodeModules` i stedet. Formaalet er at goere
  # valget synligt, ikke at blokere en ellers gyldig PR.
  Write-Host "== own-node-modules-advisory (package-lock.json aendret + junction-node_modules, #5143) ==" -ForegroundColor Cyan
  try {
    $lockDiff = @()
    $lockDiffOutput = & git --no-pager diff --name-only origin/main...HEAD 2>$null
    if ($LASTEXITCODE -eq 0 -and $lockDiffOutput) {
      $lockDiff = @($lockDiffOutput | Where-Object { $_ -match 'package-lock\.json$' })
    }
    if ($lockDiff.Count -eq 0) {
      Write-Host "  (ingen aendret package-lock.json mod origin/main - sprunget over)" -ForegroundColor DarkGray
    } else {
      foreach ($lockFile in $lockDiff) {
        $lockDir = Split-Path $lockFile -Parent
        $nmPath = if ($lockDir) { Join-Path $root (Join-Path $lockDir 'node_modules') } else { Join-Path $root 'node_modules' }
        if (-not (Test-Path $nmPath)) { continue }
        $nmItem = Get-Item $nmPath -Force -ErrorAction SilentlyContinue
        if ($nmItem -and ($nmItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
          Write-Host "  [warn] $lockFile er aendret, men $nmPath er stadig en junction/reparse point til den delte cache." -ForegroundColor Yellow
          Write-Host "         Overvej at have oprettet dette worktree med 'scripts/new-worktree.ps1 -OwnNodeModules' (#5143)." -ForegroundColor Yellow
        }
      }
    }
  } catch {
    # Advisory-only - fejler aldrig preflight paa git-/filsystem-infrastruktur.
  }

  Write-Host "== dependabot-exceptions-guard (ignores/allowlists uden issue+review-dato, #4551) ==" -ForegroundColor Cyan
  node scripts/check-dependabot-exceptions.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "dependabot-exceptions-guard" }

  Write-Host "== t2-container-guard (DataTable in a T1 max-w-4xl container, #3454) ==" -ForegroundColor Cyan
  node scripts/lint-t2-container-guard.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "t2-container-guard" }

  # #4330: fanger et required check-navn der forsvinder i en workflow-refaktor.
  # Uden den venter branch protection i al evighed paa et check der aldrig
  # rapporterer, og symptomet rammer foerst NAESTE PR.
  Write-Host "== required-ci-jobs-guard (tabte required check-navne, #4330) ==" -ForegroundColor Cyan
  node scripts/check-required-ci-jobs.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "required-ci-jobs-guard" }

  # #8802: CI'ens kopi koerer ikke paa kladder (ops-script-tests springes over),
  # saa lanen faar besked her, foer PR'en markeres klar.
  Write-Host "== workflow-draft-skip-guard (kladder uden tung CI, #8802) ==" -ForegroundColor Cyan
  node scripts/check-workflow-draft-skip.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "workflow-draft-skip-guard" }

  Write-Host "== retired-route-links-guard (#8398) ==" -ForegroundColor Cyan
  node --test scripts/check-retired-route-links.test.mjs frontend/src/App.racesLegacyRedirect.test.js
  if ($LASTEXITCODE -ne 0) { $failed += "retired-route-links-guard (selvtest)" }
  node scripts/check-retired-route-links.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "retired-route-links-guard" }

  # #5369: guarden fandtes fra #5048, men blev ikke koert noget sted og stod roed
  # paa en ren main uden at nogen saa det. CI koerer den i frontend-build
  # (required); her fanges et nyt logEvent("...") uden raekke i
  # ANALYTICS_STACK.md §3 eller uden navn i KNOWN_EVENTS foer push.
  Write-Host "== event-catalog-guard (player_events-navne i KNOWN_EVENTS + ANALYTICS_STACK §3, #5369) ==" -ForegroundColor Cyan
  node --test scripts/check-event-catalog.test.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "event-catalog-guard (selvtest)" }
  node scripts/check-event-catalog.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "event-catalog-guard" }

  # #5093 (ejer-valg 18/9: A): docs/NOW.md er den eneste kilde til "aktivt
  # issue" + "Working agent"-claim - en PR der roerer den skal fejle i CI
  # medmindre PR-titlen er en close-out (docs(now)/docs(close-out)). Lokalt
  # (her) er PR_TITLE typisk usat foer PR'en er oprettet - scriptet advarer i
  # det tilfaelde i stedet for at fejle; CI paa selve PR'en haandhaever.
  Write-Host "== now-md-sidecar-guard (PR der roerer docs/NOW.md kraever docs(now)/docs(close-out)-titel, #5093) ==" -ForegroundColor Cyan
  node --test scripts/check-now-md-sidecar.test.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "now-md-sidecar-guard (selvtest)" }
  node scripts/check-now-md-sidecar.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "now-md-sidecar-guard" }

  Write-Host "== frontend eslint ==" -ForegroundColor Cyan
  Push-Location (Join-Path $root "frontend")
  npm run lint
  if ($LASTEXITCODE -ne 0) { $failed += "frontend-lint" }
  Pop-Location

  # #5004: CI's static-guards-job koerer BEGGE disse (ci.yml, "Test anti-slop
  # guard" + "Run anti-slop guard"), men preflight koerte dem ikke - saa et
  # nyt slop-fund (docs/design/TASTE.md §3: unicode-pile-som-ikon, arbitraer
  # text-[Npx] under 12px, shadow-* uden for shadow-overlay, CSS/Tailwind-
  # gradient) blev foerst synligt i CI, aldrig lokalt.
  Write-Host "== anti-slop-guard (TASTE.md §3 forbudsliste, #4626/#5004) ==" -ForegroundColor Cyan
  node --test scripts/check-anti-slop.test.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "anti-slop-guard (selvtest)" }
  node scripts/check-anti-slop.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "anti-slop-guard" }

  # Forward-guard mod bart React.lazy() i frontend/src (#5014) — se scriptets
  # header for hvorfor et stale-chunk-load ellers klassificeres forkert
  # (render_error i stedet for chunk_load_error, ingen auto-reload/#4595).
  Write-Host "== lazy-with-retry-guard (bart React.lazy() uden retry-vaern, #5014) ==" -ForegroundColor Cyan
  node scripts/lint-lazy-with-retry.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "lazy-with-retry-guard" }

  # #4783: 4/9 aften blev PR #4780 merget med preflight GRØN, men CI's
  # riders-column-grant-guard og warning-budget-job blev røde for de to
  # EFTERFØLGENDE PR'er (#4779, #4781) - ingen af de to var i preflight, saa
  # en worker der fulgte "preflight grøn -> push" kunne ikke se fejlene
  # lokalt. Begge kører HELT UBETINGET i CI (ingen paths-filter paa
  # workflow-niveau, se .github/workflows/ci.yml) - saa de koeres ubetinget
  # her ogsaa, ellers er "lokal groen" stadig ikke det samme som "CI groen".
  Write-Host "== riders-column-grant-guard (kolonne-privilegier paa riders/rider_derived_abilities, #2241/#4783) ==" -ForegroundColor Cyan
  node --test scripts/lint-riders-column-grant.test.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "riders-column-grant-guard (selvtest)" }
  node scripts/lint-riders-column-grant.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "riders-column-grant-guard" }

  # Spejler CI's "warning-budget"-job praecis (backend + frontend, max 0
  # advarsler). Kan tage et minuts tid (kører eslint to gange paa frontend,
  # én gang via npm run lint ovenfor, én gang her via warning-budget-scriptet
  # for advarsels-tal) - det er prisen for at fange samme fejlklasse lokalt
  # som kostede en ekstra PR (#4782) 4/9.
  Write-Host "== eslint-warning-budget (backend + frontend, max 0 advarsler, #4783) ==" -ForegroundColor Cyan
  node scripts/check-eslint-warning-budget.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "eslint-warning-budget" }

  # #6616: de resterende "Run ..."-vagter fra CI-jobbet static-guards, som
  # preflight ikke dækkede. #6613 var grøn i preflight men rød i CI på
  # eslint-disable-count (163 nye direktiver). Alle fem er rene node-scripts
  # uden npm ci og kører hver under ~25 s. scripts/preflight-static-guard-parity.test.mjs
  # fejler hvis en ny "Run"-vagt i static-guards hverken står her eller på
  # undtagelseslisten.
  Write-Host "== ui-anti-drift-guard (ny raa hex/slop-tell/emoji over baseline, #671) ==" -ForegroundColor Cyan
  node scripts/lint-ui-slop.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "ui-anti-drift-guard" }

  Write-Host "== rider-name-guard (rytternavne kun via RiderNameCell, #9065) ==" -ForegroundColor Cyan
  node scripts/lint-rider-name.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "rider-name-guard" }

  Write-Host "== eslint-disable-guard (ratchet mod nye eslint-disable-direktiver, #4332/#6616) ==" -ForegroundColor Cyan
  node scripts/check-eslint-disable-count.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "eslint-disable-guard" }

  Write-Host "== rls-classification-guard (#4440) ==" -ForegroundColor Cyan
  node scripts/check-rls-classification-coverage.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "rls-classification-guard" }

  Write-Host "== rate-limit-coverage-guard (#530) ==" -ForegroundColor Cyan
  node scripts/check-rate-limit-coverage.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "rate-limit-coverage-guard" }

  Write-Host "== workflow-checkout-guard (persist-credentials, #5441) ==" -ForegroundColor Cyan
  node scripts/ci/check-workflow-checkout.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "workflow-checkout-guard" }

  Write-Host "== preflight/static-guards parity (#6616) ==" -ForegroundColor Cyan
  node --test scripts/preflight-static-guard-parity.test.mjs
  if ($LASTEXITCODE -ne 0) { $failed += "preflight-static-guard-parity" }

  # #6616: repo-regel - nye frontend-filer er .ts/.tsx. Kun NYE filer (diff-filter=A)
  # mod origin/main; eksisterende .js/.jsx røres ikke. Hurtig: ét git-kald.
  Write-Host "== new-frontend-file-ts-rule (nye frontend/src+tests .js(x) er forbudt, #6616) ==" -ForegroundColor Cyan
  $newJsFiles = @()
  try {
    $addedOutput = & git --no-pager diff --name-only --diff-filter=A origin/main...HEAD -- frontend/src frontend/tests 2>$null
    if ($LASTEXITCODE -eq 0 -and $addedOutput) {
      $newJsFiles = @($addedOutput | Where-Object { $_ -match '\.jsx?$' })
    }
  } catch {
    # origin/main mangler lokalt - spring over i stedet for at fejle på git-infrastruktur.
  }
  if ($newJsFiles.Count -gt 0) {
    foreach ($f in $newJsFiles) { Write-Host "  NY .js/.jsx-fil: $f (skal være .ts/.tsx)" -ForegroundColor Red }
    $failed += "new-frontend-file-ts-rule"
  } else {
    Write-Host "  (ingen nye .js/.jsx-filer under frontend/src eller frontend/tests mod origin/main)" -ForegroundColor DarkGray
  }

  # #7582 (punkt 6): tre required/CI-vagter koerte kun i CI, og typecheck-fejl
  # blev foerst fanget der (en fuld CI-runde pr. miss). Samme relevans-regel som
  # CI-jobbene: aendrede filer mod origin/main plus uncommitted aendringer. Kan
  # git ikke svare, koeres vagterne (hellere en ekstra koersel end en falsk groen).
  $changedForGuards = $null
  try {
    $committedOut = & git --no-pager diff --name-only origin/main...HEAD 2>$null
    if ($LASTEXITCODE -eq 0) {
      $workingOut = & git --no-pager diff --name-only HEAD 2>$null
      if ($LASTEXITCODE -eq 0) {
        $changedForGuards = @(@($committedOut) + @($workingOut) | Where-Object { $_ } | Sort-Object -Unique)
      }
    }
  } catch {
    $changedForGuards = $null
  }
  function Test-ChangedMatch([string]$pattern) {
    if ($null -eq $changedForGuards) { return $true }
    return @($changedForGuards | Where-Object { $_ -match $pattern }).Count -gt 0
  }

  # Spejler .github/workflows/frontend-typecheck.yml's scope-trin (required check).
  Write-Host "== frontend-typecheck-baseline (checkJs-budget pr. fil og kode, #7148/#7582) ==" -ForegroundColor Cyan
  if (Test-ChangedMatch '^(frontend/|backend/|package\.json$|package-lock\.json$|scripts/ci/typecheck-baseline|scripts/ci/tsc7|\.github/workflows/frontend-typecheck\.yml$)') {
    node scripts/ci/typecheck-baseline.mjs
    if ($LASTEXITCODE -ne 0) { $failed += "frontend-typecheck-baseline" }
  } else {
    Write-Host "  (ingen frontend-, backend- eller typecheck-filer aendret mod origin/main - sprunget over)" -ForegroundColor DarkGray
  }

  # Spejler ts-core-ratchet.yml (required check). Kernen er backend/.
  Write-Host "== ts-core-ratchet (kernen maa ikke blive mere utjekket, #7582) ==" -ForegroundColor Cyan
  if (Test-ChangedMatch '^(backend/|scripts/(check-)?ts-core-ratchet)') {
    node scripts/check-ts-core-ratchet.mjs
    if ($LASTEXITCODE -ne 0) { $failed += "ts-core-ratchet" }
  } else {
    Write-Host "  (ingen backend- eller ratchet-filer aendret mod origin/main - sprunget over)" -ForegroundColor DarkGray
  }

  # Spejler feature-registry-check.yml's registry-freshness (samme paths-filter).
  Write-Host "== registry-freshness (docs/FEATURE_STATUS.md i sync med registret, #4921/#7582) ==" -ForegroundColor Cyan
  if (Test-ChangedMatch '^(docs/FEATURE_REGISTRY\.yml|docs/FEATURE_STATUS\.md|scripts/generate-feature-status\.mjs|scripts/check-feature-registry-flags|scripts/registry-migration-order|database/2026-.*\.sql|scripts/feature-registry-flag-expiry|\.github/workflows/feature-registry-check\.yml)') {
    node scripts/generate-feature-status.mjs --check
    if ($LASTEXITCODE -ne 0) {
      Write-Host "  Ret: koer 'node scripts/generate-feature-status.mjs' og commit docs/FEATURE_STATUS.md." -ForegroundColor Yellow
      $failed += "registry-freshness"
    }
  } else {
    Write-Host "  (ingen registry-filer aendret mod origin/main - sprunget over)" -ForegroundColor DarkGray
  }
}
finally {
  Pop-Location
}

if ($failed.Count -gt 0) {
  Write-Host ("PREFLIGHT RØD: {0}" -f ($failed -join ", ")) -ForegroundColor Red
  exit 1
}

# Stamp: markér at preflight kørte grønt på DENNE arbejdstræ-tilstand.
# check-preflight-before-push.sh sammenligner stamp'ens mtime mod de ændrede
# filers mtime ved `git push` og advarer hvis preflight er forældet.
# Ligger under .git/ (ikke i repoet) og er worktree-specifik via --git-path.
try {
  $stamp = (& git rev-parse --git-path preflight-ok).Trim()
  if ($stamp) {
    Set-Content -Path $stamp -Value "preflight groen $(Get-Date -Format o)" -Encoding utf8
  }
} catch {
  # Stamp er en bekvemmelighed, ikke en gate. Fejler den, så fejler preflight ikke.
}

Write-Host "PREFLIGHT GRØN — klar til push (husk tests + PR-body-reglerne i headeren)." -ForegroundColor Green
exit 0