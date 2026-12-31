param(
  [int]$WarnTokens = 7500,
  [int]$FailTokens = 12000,
  [int]$MaxTranscriptBytes = 900000,
  [int]$HarnessTokensEstimate = 5700,
  [switch]$FailOnWarning,
  # Pre-push: maal ikke hukommelsens vaekst. Den maales ved close-out, og maalepunktet flyttes derfra.
  [switch]$SkipMemoryGrowth,
  [string]$BaselineOut = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Approksimation: tegn / 4 (afrundet op). Ingen ægte tokenizer i pwsh uden eksternt
# afhaengighed; chars/4 er den samme tommelfingerregel Anthropic bruger til grove estimater
# og matcher maalingen i issue #3753 ("Malt 14/8 med wc -c divideret med 4"). Det er en
# approksimation, ikke en praecis tokenizer-taelling - den kan afvige nogle procent fra den
# rigtige model-tokenizer, men er stabil nok til at fange drift over tid og til at sammenligne
# mod de tekst-baserede budgetter i CLAUDE.md.
function Get-ApproxTokens {
  param([string]$Path)
  if (-not (Test-Path $Path)) { return 0 }
  # Normalisér CRLF -> LF FØR divisionen (#2682-review). core.autocrlf=true betyder at samme
  # blob har forskellig laengde alt efter checkout, og hvert CR taeller med i .Length. Konkret
  # maalte docs/NOW.md 1193 tok (WARN) i et LF-checkout og 1203 tok (FAIL) i et CRLF-worktree
  # UDEN at indholdet var aendret. Gaten skal doemme paa indhold, ikke paa line endings.
  $raw = (Get-Content $Path -Raw)
  if ($null -eq $raw) { return 0 }
  $chars = ($raw -replace "`r`n", "`n").Length
  return [math]::Ceiling($chars / 4)
}

function Add-Result {
  param(
    [System.Collections.Generic.List[object]]$Results,
    [string]$Name,
    [string]$Status,
    [string]$Detail
  )
  $Results.Add([PSCustomObject]@{
    Check = $Name
    Status = $Status
    Detail = $Detail
  })
}

$repoRoot = (& git rev-parse --show-toplevel 2>$null)
if (-not $repoRoot) { throw "Not inside a git repo." }
$repoRoot = $repoRoot.Trim()
Set-Location $repoRoot

$results = New-Object System.Collections.Generic.List[object]

# CodexOnly = true betyder filen kun auto-loades af Codex CLI (AGENTS.md-konvention), ikke Claude Code.
# Begge regnes til Codex cold-start; kun !CodexOnly regnes til Claude cold-start.
# Ref: #382 maalings-fix. Codex auto-loader AGENTS.md (OpenAI Codex-konvention); Claude Code loader CLAUDE.md.
$contextFiles = @(
  # Forward-guard (#2682): Fail sænket 2000 -> 1750 da CLAUDE.md blev trimmet 1.999 -> ~1.566 tok.
  # Den gamle grænse på 2000 lod filen drive 194 tok opad mellem 19/7 og 30/8 uden at gaten bed;
  # den stod til sidst 1 token fra FAIL. Første trim ramte 1.460, men review viste at det var sket
  # ved at fjerne BINDENDE regler (TIER FULL, playwright-3-projekter, page-template-værdierne) og
  # ikke kun begrundelser - de er skrevet tilbage, så det reelle gulv er ~1.566. 1750 giver ~185 tok
  # arbejdsluft og fanger drift TIDLIGT. Warn 1200 er fortsat det egentlige mål.
  # Reglerne selv er dækket af claude-md-required-rules-vagten længere nede: en fremtidig trim kan
  # ikke længere købe tokens ved at slette et krav uden at gaten exit 1'er.
  @{ Name = "CLAUDE.md"; Path = "CLAUDE.md"; Warn = 1200; Fail = 1750 },
  @{ Name = "AGENTS.md"; Path = "AGENTS.md"; Warn = 4500; Fail = 6500; CodexOnly = $true },
  # NOW.md's PRIMÆRE budget er TOKENS mod ~1.200 (CLAUDE.md close-out punkt 2, #1275).
  # Linjer (now-md-budget herunder: warn 30 / fail 40) er sekundær. Gaten stod tidligere
  # omvendt - linjer var reelt eneste håndhævede grænse, mens disse token-tærskler var
  # hævet til 2000/3000 for at undgå cry-wolf på en linje-compliant fil. Det maskerede
  # præcis den drift #3753 rapporterede: 18 linjer (grønt), men ~1.815-2.700 tokens reelt,
  # fordi linjerne var lange. Sat tilbage til det oplyste budget - lidt margin til Warn,
  # Fail ved selve "maks ~1.200".
  @{ Name = "NOW.md"; Path = "docs/NOW.md"; Warn = 1000; Fail = 1200 },
  @{ Name = "GUARDRAILS_CORE.md"; Path = "docs/GUARDRAILS_CORE.md"; Warn = 1300; Fail = 2200 },
  @{ Name = "SESSION_CONTEXT.md"; Path = ".codex.local/SESSION_CONTEXT.md"; Warn = 800; Fail = 1200; OptionalCache = $true; CodexOnly = $true },
  # MASTERPLAN.md er IKKE auto-loaded ved session-start (den er under "On-demand docs" i
  # CLAUDE.md, ikke "Start"), så den tæller ikke med i cold-start-aggregatet (ExcludeFromColdStart).
  # Egen gate (#3753). Hævet fra 1300/1500 (#7631, ejer 23/11 på #8584): MASTERPLAN er nu den
  # interne sandhed i fem sektioner (Denne uge, Næste uge, S6, Senere, Parkeret), og hvert punkt
  # bærer issue + ejer + dato + status, så samme indhold fylder mere end den gamle prosa. Første
  # udgave i tre lag målte ~2.260 tok; Fail 3000 giver plads til en travl uge, men fanger at
  # historik hober sig op. Historik hører til i git-loggen, ikke i filen: rammer filen loftet,
  # er svaret at rydde afsluttede punkter (fjern-reglen #8230), ikke at hæve grænsen igen.
  @{ Name = "MASTERPLAN.md"; Path = "docs/MASTERPLAN.md"; Warn = 4000; Fail = 4500; ExcludeFromColdStart = $true },
  # FEATURE_STATUS.md er GENERERET fra docs/FEATURE_REGISTRY.yml (#4921) og auto-loader ikke
  # (on-demand-doc), saa den taeller ikke med i cold-start (ExcludeFromColdStart). Egen gate,
  # fordi hele pointen med at erstatte 33 KB prosa er at status-filen skal kunne LAESES af en
  # agent uden at aede budgettet: #4921's acceptkriterium er <3.000 tok. Vokser registret over
  # loftet, er svaret at forkorte noter - ikke at haeve graensen.
  @{ Name = "FEATURE_STATUS.md"; Path = "docs/FEATURE_STATUS.md"; Warn = 2600; Fail = 3000; ExcludeFromColdStart = $true }
)

$claudeFileTotal = 0
$codexFileTotal = 0
foreach ($item in $contextFiles) {
  if (-not (Test-Path $item.Path)) {
    $optionalCache = $item.ContainsKey("OptionalCache") -and $item.OptionalCache
    $missingStatus = if ($optionalCache) { "OK" } else { "WARN" }
    $missingDetail = if ($optionalCache) { "missing optional cache" } else { "missing" }
    Add-Result $results $item.Name $missingStatus $missingDetail
    continue
  }
  $tokens = Get-ApproxTokens $item.Path
  $isCodexOnly = $item.ContainsKey("CodexOnly") -and $item.CodexOnly
  $excludeFromColdStart = $item.ContainsKey("ExcludeFromColdStart") -and $item.ExcludeFromColdStart
  if (-not $excludeFromColdStart) {
    $codexFileTotal += $tokens
    if (-not $isCodexOnly) { $claudeFileTotal += $tokens }
  }
  $lines = (Get-Content $item.Path | Measure-Object -Line).Lines
  $status = if ($tokens -gt $item.Fail) { "FAIL" } elseif ($tokens -gt $item.Warn) { "WARN" } else { "OK" }
  $scope = if ($isCodexOnly) { " [Codex-only]" } else { "" }
  Add-Result $results $item.Name $status "$tokens approx tokens, $lines lines$scope"
}

# Legacy alias for backward compat - matcher Codex cold-start (alle filer)
$total = $codexFileTotal
$claudeStatus = if ($claudeFileTotal -gt $FailTokens) { "FAIL" } elseif ($claudeFileTotal -gt $WarnTokens) { "WARN" } else { "OK" }
$codexStatus = if ($codexFileTotal -gt $FailTokens) { "FAIL" } elseif ($codexFileTotal -gt $WarnTokens) { "WARN" } else { "OK" }
Add-Result $results "claude-context-files" $claudeStatus "$claudeFileTotal approx tokens (Claude Code auto-load: CLAUDE.md + NOW.md + GUARDRAILS_CORE.md)"
Add-Result $results "codex-context-files" $codexStatus "$codexFileTotal approx tokens (Codex auto-load: ovenstaaende + AGENTS.md + SESSION_CONTEXT.md)"

# Ydre @(): findes kun een af filerne, skal det stadig vaere en liste (.Count under StrictMode).
$memoryCandidates = @(@(
  (Join-Path $env:USERPROFILE ".claude\projects\C--dev-CyclingZone\memory\MEMORY.md"),
  (Join-Path $env:OneDrive "CyclingZone-context\memory\MEMORY.md")
) | Where-Object { $_ -and (Test-Path $_) })
$memoryTokens = 0
if ($memoryCandidates.Count -gt 0) {
  $memoryPath = $memoryCandidates[0]
  $memoryTokens = Get-ApproxTokens $memoryPath
  # Tærskler hævet 2026-06-25 (governance-audit): de gamle 1500/2000 var sat da MEMORY.md var
  # ~1.400 tok. Efter at have demoteret alt graduaret/smalt til WARM koster de tilbageværende
  # ~38 hårdt-tjente guards legitimt ~2.700 tok. Auto-loaded adfærds-memory er den billigste
  # token (ændrer adfærd hver session) — gaten skal fange ægte drift (vi var på 3.600), ikke
  # tvinge sletning af guards der bider. Hold i sync med scripts/hooks/check-memory-budget.sh.
  $memoryStatus = if ($memoryTokens -gt 3200) { "FAIL" } elseif ($memoryTokens -gt 2800) { "WARN" } else { "OK" }
  Add-Result $results "claude-memory" $memoryStatus "$memoryTokens approx tokens in MEMORY.md (HOT auto-load; target <=2800, fail >3200)"
  $total += $memoryTokens
} else {
  Add-Result $results "claude-memory" "WARN" "MEMORY.md not found"
}

$projectDir = Join-Path $env:USERPROFILE ".claude\projects\C--dev-CyclingZone"
if (Test-Path $projectDir) {
  $latestTranscript = Get-ChildItem $projectDir -File -Filter "*.jsonl" |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if ($latestTranscript) {
    # Den AKTIVE sessions transcript vokser ubundet og kan ikke reduceres midt i en
    # session — størrelsen siger intet om hvad der pushes og er ikke handlingsbar her.
    # Et FAIL ramte derfor enhver lang session uanset kvalitet (cry-wolf, audit 2026-06-02).
    # → Aldrig FAIL. Kun en blød WARN ved meget stor fil (nudge til /compact eller frisk session).
    $status = if ($latestTranscript.Length -gt ($MaxTranscriptBytes * 3)) { "WARN" } else { "INFO" }
    $kb = [math]::Round($latestTranscript.Length / 1024, 1)
    $note = if ($status -eq "WARN") { " — overvej /compact eller frisk session" } else { "" }
    Add-Result $results "latest-transcript" $status "$kb KB, $($latestTranscript.Name)$note"
  } else {
    Add-Result $results "latest-transcript" "OK" "no transcripts found"
  }
} else {
  Add-Result $results "latest-transcript" "WARN" "Claude project dir not found"
}

$prefetchPath = "scripts/session-prefetch-issue.sh"
if (Test-Path $prefetchPath) {
  $prefetch = Get-Content $prefetchPath -Raw
  $bounded = ($prefetch -match "BODY_LIMIT") -and ($prefetch -match "COMMENT_LIMIT") -and ($prefetch -match "MAX_COMMENTS")
  Add-Result $results "issue-prefetch-bounds" ($(if ($bounded) { "OK" } else { "FAIL" })) ($(if ($bounded) { "bounded" } else { "missing bounds" }))
}

$memoryDirTokens = 0
if ($memoryCandidates.Count -gt 0) {
  $memoryDir = Split-Path $memoryCandidates[0] -Parent
  $memoryFiles = @(Get-ChildItem $memoryDir -Filter "*.md" -ErrorAction SilentlyContinue)
  foreach ($f in $memoryFiles) {
    $memoryDirTokens += [math]::Ceiling($f.Length / 4)
  }
  Add-Result $results "memory-dir-total" "INFO" "$memoryDirTokens approx tokens across $($memoryFiles.Count) memory files (on-demand)"

  # Vaekst og dubletter (#380/#8331). Afloeser den ugentlige opgave: koeres her ved close-out,
  # kun lokalt, og melder kun ved over 10 % vaekst paa en uge eller ved dubletter.
  # CZ_MEMORY_DIR: samme mappe som linjerne ovenfor, ogsaa naar kun OneDrive-kopien findes.
  $memAudit = $null
  if (-not $SkipMemoryGrowth) {
    $previousMemoryDir = $env:CZ_MEMORY_DIR
    try {
      if (-not $previousMemoryDir) { $env:CZ_MEMORY_DIR = $memoryDir }
      $memAudit = & node (Join-Path $PSScriptRoot "audit-memory-dir.mjs") --growth | ConvertFrom-Json
    } catch { $memAudit = $null } finally { $env:CZ_MEMORY_DIR = $previousMemoryDir }
  }
  if ($SkipMemoryGrowth) {
    Add-Result $results "memory-dir-growth" "INFO" "springes over her, maales ved close-out"
  } elseif (-not $memAudit) {
    Add-Result $results "memory-dir-growth" "WARN" "audit-memory-dir.mjs --growth gav intet svar"
  } else {
    if ($null -eq $memAudit.growthPct) {
      Add-Result $results "memory-dir-growth" "OK" "ny maaling startet ($($memAudit.approxTokens) tok)"
    } else {
      $growthStatus = if ($memAudit.growthPct -gt 10) { "WARN" } else { "OK" }
      Add-Result $results "memory-dir-growth" $growthStatus "$($memAudit.growthPct)% siden $($memAudit.since)"
    }
    $dups = @($memAudit.duplicates)
    if ($dups.Count -gt 0) {
      $pairs = ($dups | Select-Object -First 5 | ForEach-Object { "$($_.a) = $($_.b)" }) -join "; "
      Add-Result $results "memory-dir-duplicates" "WARN" "$($dups.Count) par ligner hinanden, saml dem: $pairs"
    }
  }

  $memoryPath = $memoryCandidates[0]
  $memoryLines = (Get-Content $memoryPath | Measure-Object -Line).Lines
  # Linje-tærskler hævet 2026-06-25 (governance-audit) — se claude-memory-kommentar ovenfor.
  $memoryLineStatus = if ($memoryLines -gt 54) { "FAIL" } elseif ($memoryLines -gt 48) { "WARN" } else { "OK" }
  Add-Result $results "memory-hot-budget" $memoryLineStatus "MEMORY.md $memoryLines lines (target <48, fail >54)"
}

$hotFiles = @(
  @{ Name = "claude-md-budget"; Path = "CLAUDE.md"; WarnLines = 60; FailLines = 80 },
  @{ Name = "now-md-budget"; Path = "docs/NOW.md"; WarnLines = 30; FailLines = 40 }
)
foreach ($hot in $hotFiles) {
  if (Test-Path $hot.Path) {
    $hotLines = (Get-Content $hot.Path | Measure-Object -Line).Lines
    $hotStatus = if ($hotLines -gt $hot.FailLines) { "FAIL" } elseif ($hotLines -gt $hot.WarnLines) { "WARN" } else { "OK" }
    Add-Result $results $hot.Name $hotStatus "$($hot.Path) $hotLines lines (target <$($hot.WarnLines), fail >$($hot.FailLines))"
  }
}

# Forward-guard (#2682-review): et token-trim af CLAUDE.md fjernede en BINDENDE regel
# (TIER FULL-kravet) og ikke bare en begrundelse - reglen overlevede kun i en on-demand-doc,
# saa en backend-PR havde ingen lokal test-forpligtelse i den fil agenten faktisk auto-loader.
# Denne vagt holder de bindende ankre i live. Ankrene er bevidst KORTE noegleord, ikke hele
# saetninger: en omskrivning maa gerne passere, en SLETNING skal fejle.
$claudeMdAnchors = @(
  @{ Anchor = "guard-commit-branch"; Rule = "commit kun bag guard-commit-branch (hard rule 18)" },
  @{ Anchor = "Working agent"; Rule = "multi-AI claim ved session-start (#559)" },
  @{ Anchor = "preflight-pr\.ps1"; Rule = "PR-preflight foer push" },
  @{ Anchor = "TIER FULL"; Rule = "fuld lokal suite ved backend/lib-hooks/i18n/config/>6 filer" },
  @{ Anchor = "playwright"; Rule = "alle 3 playwright-projekter ved visuelle aendringer (#536)" },
  @{ Anchor = "PAGE_TEMPLATES\.md"; Rule = "bindende page templates (#2849)" },
  @{ Anchor = "patch-notes/pending/"; Rule = "patch notes ved brugerrettet aendring" },
  @{ Anchor = "check-agent-token-hygiene\.ps1"; Rule = "token-hygiejne ved close-out" },
  @{ Anchor = "schema-snapshot\.json"; Rule = "slaa kolonnenavne op foer ad-hoc SQL (#3769)" },
  @{ Anchor = "FEATURE_REGISTRY\.yml"; Rule = "feature-registret opdateres i samme PR (hard rule 30 (e), #4921)" }
)
if (Test-Path "CLAUDE.md") {
  $claudeMdRaw = (Get-Content "CLAUDE.md" -Raw)
  $missingAnchors = @($claudeMdAnchors | Where-Object { $claudeMdRaw -notmatch $_.Anchor })
  if ($missingAnchors.Count -gt 0) {
    $missingDetail = ($missingAnchors | ForEach-Object { $_.Rule }) -join "; "
    Add-Result $results "claude-md-required-rules" "FAIL" "$($missingAnchors.Count) bindende regel(er) mangler i CLAUDE.md: $missingDetail"
  } else {
    Add-Result $results "claude-md-required-rules" "OK" "$($claudeMdAnchors.Count) bindende ankre til stede"
  }
}

# Samme vagt for AGENTS.md (#4502). AGENTS.md brød sin FAIL-graense 31/8 da fire nye
# SSOT-omraader (#4266) og dev-server-linjen (#3024) landede samme morgen: 6.309 -> 6.574
# mod loftet 6.500. Rettelsen flyttede hver regels HAENDELSES-blok til
# NIGHT_WAVE_RUNBOOK.md og lod reglerne selv blive. Denne vagt er det der goer det trim
# sikkert: en fremtidig trim kan ikke koebe tokens ved at slette en regel.
# Ankrene er KORTE noegleord - en omskrivning maa passere, en SLETNING skal fejle.
$agentsMdAnchors = @(
  @{ Anchor = "TaskStop"; Rule = "10 terminal-tilstand du har SET" },
  @{ Anchor = "positiv observation"; Rule = "11 paastand om systemtilstand" },
  @{ Anchor = "PR-loftet er fjernet"; Rule = "12 PR-loftet fjernet (#5510), lanerne+semaforen er bremsen" },
  @{ Anchor = "GENMAALES|GENMÅLES"; Rule = "13 ingen paastand uden maaling" },
  @{ Anchor = "Isolation er infrastruktur"; Rule = "14 isolation foer skala" },
  @{ Anchor = "Mennesket beslutter"; Rule = "15 AI fremskaffer beviset" },
  @{ Anchor = "vaegur-tiden|vægur-tiden"; Rule = "16 test maa ikke laese vaegur" },
  @{ Anchor = "Offentlighedspolitik for balance-tal"; Rule = "17 balance-tal er private" },
  @{ Anchor = "guard-commit-branch"; Rule = "18 commit bag branch-guard" },
  @{ Anchor = "skip-logik paa prod-deploy|skip-logik på prod-deploy"; Rule = "19 konservativ build-selektion" },
  @{ Anchor = "Deploy-verify"; Rule = "20 deploy-verify er del af merge" },
  @{ Anchor = "Per-agent-timeout"; Rule = "21 timeout skaleres med samtidighed" },
  @{ Anchor = "Dispatch-forfilter"; Rule = "22 forfilter foer hver spawn" },
  @{ Anchor = "Post-merge guard-tjek"; Rule = "23 verificer main efter salve" },
  @{ Anchor = "e2e-slottet"; Rule = "24 orkestratoren ejer e2e-slottet" },
  @{ Anchor = "Design-gate foer build|Design-gate før build"; Rule = "25 design-gate foer build" },
  @{ Anchor = "Visuelt bevis foer release|Visuelt bevis før release"; Rule = "26 visuelt bevis foer release" },
  @{ Anchor = "beslutningskort"; Rule = "27 spoergsmaal med anbefaling foerst" },
  @{ Anchor = "Testplan er en del af designet"; Rule = "28 testplan hoerer til designet" },
  @{ Anchor = "enhver udtalelse om projektets tilstand"; Rule = "29 NOW.md foer udtalelse om tilstand" },
  @{ Anchor = "Omraadets SSOT|Områdets SSOT"; Rule = "30 SSOT laeses og opdateres i samme PR" },
  @{ Anchor = "Et gulv er aldrig en godkendelse"; Rule = "30b gulv er ikke godkendelse" },
  # Regel 35 skal staa i auto-loaded core; et link alene bevarer ikke ejer-gates.
  @{ Anchor = "Altid ejer-gated, også uden for en merge: UI, spillertekst, spillervendte tal, migrationer, flag-flips, prod-skrivninger, release/deploy/overvågning"; Rule = "35 ejer-gates ogsaa uden for merge" },
  @{ Anchor = "Før enhver merge eller merge-anbefaling: læs.*AGENT_RULE_DETAILS\.md#regel-35.*fuldt"; Rule = "35 laes fuld regel foer merge/anbefaling" }
)
if (Test-Path "AGENTS.md") {
  $agentsMdRaw = (Get-Content "AGENTS.md" -Raw)
  $missingAgentsAnchors = @($agentsMdAnchors | Where-Object { $agentsMdRaw -notmatch $_.Anchor })
  if ($missingAgentsAnchors.Count -gt 0) {
    $missingAgentsDetail = ($missingAgentsAnchors | ForEach-Object { $_.Rule }) -join "; "
    Add-Result $results "agents-md-required-rules" "FAIL" "$($missingAgentsAnchors.Count) bindende regel(er) mangler i AGENTS.md: $missingAgentsDetail"
  } else {
    Add-Result $results "agents-md-required-rules" "OK" "$($agentsMdAnchors.Count) bindende ankre til stede"
  }
}

# Codex' hook-konfiguration maa kun pege paa TRACKEDE scripts (#5065).
# Haendelsen: .codex/hooks.json pegede paa lokale kopier i .codex/hooks/ (hele
# .codex/ var gitignored). Kopierne driftede maaneder bag Claudes versioner -
# secret-blokkeren manglede #3342 og get-test-token --print-blokeringen (leak
# 4/8), sanitize-secrets manglede 100 linjer. En lokal-only sikkerhedsguard er
# usynlig for review, naar aldrig andre PC'er og er et hard rule 2-brud.
# Denne vagt fanger enhver fremtidig hook-reference til en ikke-tracked fil.
if (Test-Path ".codex/hooks.json") {
  try {
    $codexHooks = Get-Content ".codex/hooks.json" -Raw | ConvertFrom-Json
    $hookPaths = New-Object System.Collections.Generic.List[string]
    foreach ($event in $codexHooks.hooks.PSObject.Properties) {
      foreach ($group in $event.Value) {
        foreach ($h in $group.hooks) {
          # Check BOTH the tracked portable launcher and its delegated script.
          $references = [regex]::Matches($h.command, '(?:^|\s|["''])((?:\.claude|scripts|\.codex)/[^\s"'']+\.(?:sh|ps1|mjs|js))(?=$|\s|["''])')
          if ($references.Count -eq 0) {
            throw "Ingen kontrollerbare script-referencer i hook command"
          }
          foreach ($reference in $references) {
            $hookPaths.Add($reference.Groups[1].Value.Replace('\', '/')) | Out-Null
          }
        }
      }
    }
    $untracked = @()
    foreach ($p in ($hookPaths | Select-Object -Unique)) {
      $rel = $p -replace '^.*?CyclingZone/', ''
      git ls-files --error-unmatch -- $rel *> $null
      if ($LASTEXITCODE -ne 0) { $untracked += $rel }
    }
    if ($untracked.Count -gt 0) {
      Add-Result $results "codex-hooks-tracked" "FAIL" "$($untracked.Count) hook(s) i .codex/hooks.json peger paa ikke-tracked fil(er): $($untracked -join ', ') - lokal-only guards drifter (#5065)"
    } else {
      Add-Result $results "codex-hooks-tracked" "OK" "$($hookPaths.Count) hook-referencer peger alle paa trackede filer"
    }
  } catch {
    Add-Result $results "codex-hooks-tracked" "FAIL" "Kunne ikke kontrollere .codex/hooks.json: $($_.Exception.Message)"
  }
}

$hostname = $env:COMPUTERNAME
$snapshotPath = "docs/metrics/harness-snapshot-$hostname.json"
$harnessSource = "estimate"
$harnessValue = $HarnessTokensEstimate
if (Test-Path $snapshotPath) {
  try {
    $snap = Get-Content $snapshotPath -Raw | ConvertFrom-Json
    if ($snap.total_harness_tokens -and ($snap.total_harness_tokens -gt 0)) {
      $harnessValue = [int]$snap.total_harness_tokens
      $harnessSource = "measured-snapshot ($snapshotPath)"
    }
  } catch {
    Add-Result $results "harness-snapshot-parse" "WARN" "Kunne ikke parse $snapshotPath, bruger default estimate $HarnessTokensEstimate"
  }
} else {
  Add-Result $results "harness-snapshot-missing" "WARN" "Ingen $snapshotPath for denne PC - fall-back til hardkodet estimate. Se docs/metrics/HARNESS_MEASUREMENT.md for hvordan du tager en maaling."
}

Add-Result $results "harness-blob-estimate" "INFO" "$harnessValue approx tokens (source: $harnessSource)"

# Cold-start split: Claude Code vs Codex CLI auto-loader forskellige filer (#382).
$claudeColdStart = $claudeFileTotal + $memoryTokens + $harnessValue
$codexColdStart = $codexFileTotal + $memoryTokens + $harnessValue
# Cold-start-aggregatet = controllable (docs+memory) + harness-blob. De HANDLINGSBARE
# dele er allerede gated andetsteds: docs via claude/codex-context-files, memory via
# claude-memory + memory-hot-budget. Harness-blobben ($harnessValue tok) er infrastruktur
# (system-prompt + MCP/tool-schemas + skills) og kan IKKE reduceres ved at redigere docs —
# kun ved at disconnecte connectors/plugins (docs/AI_OPS_DISABLE_PLAYBOOK.md). På denne PC
# er harness alene ~15k tok, så et FAIL-gate på aggregatet (tærskel 12k/16k) var strukturelt
# umuligt at tilfredsstille via doc-trimning = cry-wolf (sundhedsaudit 2026-06-02).
# → Rapportér aggregatet som INFO til baseline-tracking; gating sker på de handlingsbare del-checks.
$claudeControllable = $claudeFileTotal + $memoryTokens
$codexControllable = $codexFileTotal + $memoryTokens
Add-Result $results "claude-cold-start-est" "INFO" "$claudeColdStart approx tokens (controllable $claudeControllable docs+memory, gated separat; harness $harnessValue infra, ej doc-reducerbar)"
Add-Result $results "codex-cold-start-est" "INFO" "$codexColdStart approx tokens (controllable $codexControllable docs+memory, gated separat; harness $harnessValue infra, ej doc-reducerbar)"

# Legacy alias - matcher codex (worst case) for backward compat med eksisterende baselines.
$coldStartTotal = $codexColdStart
Add-Result $results "cold-start-total-est" "INFO" "$coldStartTotal approx tokens (legacy alias = codex cold-start)"

Write-Host ""
Write-Host "Agent token hygiene"
Write-Host "==================="
$results | Format-Table -AutoSize

$failures = @($results | Where-Object { $_.Status -eq "FAIL" })
$warnings = @($results | Where-Object { $_.Status -eq "WARN" })
Write-Host ""
Write-Host "Summary: $($failures.Count) fail, $($warnings.Count) warn, $(@($results | Where-Object { $_.Status -eq 'OK' }).Count) ok"

if ($BaselineOut) {
  $baseline = [PSCustomObject]@{
    timestamp = (Get-Date -Format "yyyy-MM-ddTHH:mm:ssK")
    host = $hostname
    cold_start_total_est = $coldStartTotal
    claude_cold_start_est = $claudeColdStart
    codex_cold_start_est = $codexColdStart
    file_context_total = $total
    claude_file_total = $claudeFileTotal
    codex_file_total = $codexFileTotal
    harness_blob_value = $harnessValue
    harness_blob_source = $harnessSource
    memory_dir_total = $memoryDirTokens
    checks = $results
  }
  $baselineDir = Split-Path $BaselineOut -Parent
  if ($baselineDir -and -not (Test-Path $baselineDir)) {
    New-Item -ItemType Directory -Path $baselineDir -Force | Out-Null
  }
  $baseline | ConvertTo-Json -Depth 6 | Out-File -FilePath $BaselineOut -Encoding UTF8
  Write-Host ""
  Write-Host "Baseline written: $BaselineOut"
}

if ($failures.Count -gt 0) { exit 1 }
if ($FailOnWarning.IsPresent -and $warnings.Count -gt 0) { exit 1 }
exit 0
