# merge-queue.ps1
#
# Merge-koe-guard: een merge ad gangen, vent paa Railway-deploy + groen
# "Deploy verify" (eller mindst -MinWaitMinutesNoBackend) foer naeste merge,
# og merg aldrig i etape-tick-vinduet HH:57-HH:03 (#4919).
#
# Baggrund: 6/9 kl. 15:46 blev fem backend-PR'er merget i kaede paa eet
# minut (#4890 #4892 #4891 #4893 #4894). Main var groen bagefter (371/371
# v4-tests, tsc), men Railway deployede fem gange i traek, og "Deploy
# verify" blev roed i de sekunder hvor deploys afloeste hinanden (health
# 502). Genkoersel var groen - ingen spillerskade maalt, men moensteret kan
# ramme en etape-tick (hver hele time).
#
# Hvad scriptet goer pr. PR i den angivne raekkefolge:
#   1. Venter til uden for etape-tick-vinduet (HH:57 - HH:03).
#   2. Tjekker at alle PAAKRAEVEDE checks er groenne (`gh pr checks --required`), at
#      review-gate-checket er groent OG at gaten evalueret LIVE er groen paa det pinnede
#      hoved (`review-gate.mjs merge-check`, #8944) - ogsaa lige foer selve merget.
#      Spillervendte PR'er kraever desuden ejerens merge-markoer paa netop det hoved
#      (`owner-go-check.mjs`, #9289 pkt. 11); mangler/ugyldig = SKIP uden ventetid.
#      23/10 (ejer: "een PR ad gangen"): er de ikke groenne endnu, stilles PR'en
#      bagerst een gang, saa klare PR'er merges foerst. Naar den er forrest igen,
#      ventes op til -WaitPendingMinutes. Ved bevist stale-base-fejl i et
#      paakraevet check kan kun den forreste PR bruge opdateringspladsen.
#      Stadig ikke groen = SKIP (koeen fortsaetter, exit 2 til sidst). Overlap med
#      en koerende boelge = SKIP. Aldrig masseopdatering af alle PR'er: 23/10 fyldte
#      12 samtidige opdateringer Actions-koeen i over en time. -StopOnRedPr = gammel
#      adfaerd (en ikke-groen PR stopper hele koeen). Roed main stopper altid.
#   3. Flytter aabne stablede PR'ers base til main og genlaeser dem FOER
#      merge/sletning af deres base-branch (#7911). Ukendt/fejl stopper koeen.
#      Merger med `gh pr merge <N> --squash --delete-branch --admin`.
#   4. Venter paa at hovedrepoets CI-workflow (ci.yml) er groent for den nye
#      main-HEAD (den commit merges skabte).
#   5. Roerer PR'en backend-PRODUKTIONSKODE (scripts/merge-queue-files.mjs;
#      tests, dev-scripts og test-data taeller ikke, ejer 10/10): venter
#      derudover paa at "Deploy verify" (.github/workflows/deploy-verify.yml -
#      Vercel/Railway-deploy + smoke-test) er groent for samme SHA. Ellers:
#      mindst -MinWaitMinutesNoBackend minutter (default 3). Ejer 10/10 (valg B):
#      op til -MaxBatch PR'er (ogsaa backend) merges i raekke med EEN
#      verifikation efter raekken; roed = STOP, resten koeres med -NoBatch.
#      #6487/#6859: koeen venter kun til jobbet "Deploy live + smoke" i Deploy
#      verify er groent ('released', laest paa JOB-niveau). Cron-beviset koerer
#      i sit eget job bagefter og alarmerer (PR-kommentar + Discord-ops) men
#      stopper ALDRIG koeen (ejer 18/10). Er jobbet "Release checks" i en
#      overdraget koersel endt roed, stopper koeen foer naeste merge.
#      #6859 merge-tog (standard): op til -MaxBatch PR'er (default 8) merges i
#      raekke med EEN verifikation efter toget. Roed = STOP, og koeen peger selv
#      den skyldige PR ud (scripts/merge-queue-train.mjs). -NoBatch = undtagelse.
#   6. Er CI eller Deploy verify roed for den nye HEAD: STOPPER koeen (roed
#      main = stop-alt-fix-foerst, jf. GITHUB_WORKFLOW.md §Hurtige merges)
#      i stedet for at merge videre ovenpaa den.
#   7. #6859 haenger-alarm: staar et vente-trin (CI main, Deploy verify, Release
#      checks) -StallMinutes (15) uden fremskridt, skrives en STALL-linje med
#      aarsag, STALL samles i digest-issuet #9056 (#9031) og koeen stopper
#      (exit 1) i stedet for at vente til timeout.
#
# Boelge-gaten (#5562): en koerende boelge blokerer kun PR'er hvis filer
# overlapper boelgens aktive ownership (`wave-policy.mjs assert-merge-allowed
# --pr N`, gentaget under state-laasen i guarded-merge, der merger med
# --match-head-commit). En legacy/ulaeselig markoer blokerer stadig alt.
#
# -DryRun: gennemgaar HELE koeen paa noejagtig samme maade som en rigtig
# koersel (inkl. et frisk checks-genkald pr. PR og etape-tick-ventepunktet),
# og standser paa PRAECIS det punkt en rigtig koersel ville standse - men
# INGEN mutations-kald (merge/gh run watch) udfoeres nogensinde. Brug denne
# til at se hvor koeen ville stoppe FOER en rigtig koersel.
#
# Sikkerhed:
#   - `gh pr checks --required` er read-only og koeres ALTID (ogsaa -DryRun).
#   - Alle mutations-kald (merge) er betinget af IKKE -DryRun.
#   - Alle gh-kald gaar via den delte retry-wrapper (scripts/lib/gh-retry.ps1).
#
# Brug (-Pr er en STRING - se param-blokken for hvorfor; komma- eller
# mellemrums-separeret, quote den fra en Bash-shell):
#   pwsh -File scripts/merge-queue.ps1 -Pr "4890,4892,4891" -DryRun   # gennemgang, intet merges
#   pwsh -File scripts/merge-queue.ps1 -Pr "4890,4892,4891"           # udfoer koeen
#   pwsh -File scripts/merge-queue.ps1 -Pr "4890" -MinWaitMinutesNoBackend 5
#
# Refs #4919, #3855.

param(
  # STRING, ikke [int[]]: kaldes typisk fra en Bash-shell ("pwsh -File ... -Pr
  # 4890,4892"), og OS-argv giver da PowerShell ÉT token "4890,4892" - uden
  # PowerShell-parserens egen komma-til-array-magi (den findes kun naar man
  # kalder direkte i PowerShell-sproget, ikke via et eksternt process-argv).
  # Et [int[]]-parameter i den situation caster HELE strengen til ét tal og
  # taber kommaet (fanget under verifikation: "-Pr 4736,3512" blev til PR
  # #47363512). Split selv nedenfor i stedet.
  [Parameter(Mandatory)]
  [string] $Pr,
  [switch] $DryRun,
  # Codex P1 (#7657): auto-toget sender det vurderede/godkendte hoved pr. PR (komma-liste i
  # samme raekkefoelge som -Pr); et andet hoved merges aldrig (SKIP, eller STOP lige foer merge).
  [string] $ExpectHead = "",
  # Owner renewal 28/10: real CodeRabbit instead of Claude for #7313 only.
  [switch] $CodeRabbitNight,
  [int] $MinWaitMinutesNoBackend = 3,
  # Ejer 8/10: en raekke af PR'er der ikke roerer backend/ merges efter
  # hinanden, og CI (main) ventes kun EEN gang paa den sidste merge-SHA (den
  # indeholder hele raekken). -NoBatch giver den gamle en-ad-gangen-adfaerd.
  [switch] $NoBatch,
  # Review #6357: hoejst saa mange PR'er i en raekke (faerre Railway-deploys i
  # traek og fejlen kan stadig peges ud til en lille gruppe). #6859 (ejer
  # 18/10): merge-tog som standard, 3 -> 5 (ejer 23/12: 8); den skyldige peges ud automatisk.
  [int] $MaxBatch = 8,
  # Codex P2 (#6861): saa laenge venter koeen paa en overdraget koersels Release checks
  # foer naeste merge (og ved koeens slutning). Haenger de laengere, stopper koeen.
  [int] $ReleaseChecksWaitMinutes = 15,
  # #6859 (ejer 18/10): haenger-alarm. Staar et trin (CI main, deploy, release
  # checks) saa mange minutter uden fremskridt, skriver koeen en STALL-linje med
  # aarsag, samler beskeden i digest-issuet #9056 (#9031, ingen Discord-ping)
  # og stopper i stedet for at vente til timeout.
  # Codex P2 (#6861): over det laengste gyldige enkelt-trin (deploy-vent op til 40 min),
  # saa et sundt trin aldrig stoppes; stadig langt under timeouts (130 min).
  [int] $StallMinutes = 45,
  [string] $Repo = "NicolaiDolmer/CyclingZone",
  # #6318: over deploy-verify.yml's timeout-minutes (100) + oprettelses-slack.
  [int] $DeployVerifyTimeoutMinutes = 140,
  # CI-plan trin 1 (ejer 17/11): main-CI tog 76-110 min i koe-spidser 16-17/11; 25 min gav
  # falske timeouts, der laaste auto-toget. Stall-vagten (45 min uden fremskridt) stopper stadig
  # et reelt haengende tog.
  [int] $CiTimeoutMinutes = 90,
  # 23/10 (ejer: "een PR ad gangen"): en PR hvis checks ikke er groenne endnu, stilles
  # bagerst i koeen een gang (klar-foerst). Naar den igen er forrest, ventes hoejst saa
  # mange minutter. Stadig ikke groen = PR'en springes over (SKIP), koeen fortsaetter.
  [int] $WaitPendingMinutes = 40,
  # 23/10: fejler et paakraevet check og er PR'en bagud for main, opdateres KUN den PR
  # (gh pr update-branch) naar den er forrest, Codex bestilles paa det nye hoved, og
  # koeen venter. Aldrig masseopdatering af alle PR'er (det fyldte Actions-koeen 23/10).
  [switch] $NoUpdateBehind,
  # Den gamle adfaerd: en PR der ikke er groen stopper hele koeen.
  [switch] $StopOnRedPr,
  # Ejer 23/10: op til saa mange deploy-PR'er (backend/Railway/Vercel) i eet tog med EEN
  # deploy-verifikation. Migrationer og race-motoren (merge-queue-files.mjs solo) koerer
  # altid alene. Roedt tog = STOP + skyldig PR (merge-queue-train.mjs). 1 = gammel adfaerd.
  [int] $MaxDeployBatch = 5,
  # #8505: een faelles hovedkontrol pr. tog styres af scripts/ci/train-check.json (skygge som
  # standard). Denne kontakt slaar baade skygge og faelles kontrol fra i netop denne koe.
  [switch] $NoSharedCheck
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot 'lib\gh-retry.ps1')
. (Join-Path $PSScriptRoot 'lib\league-check.ps1')
. (Join-Path $PSScriptRoot 'lib\stacked-prs.ps1')
$script:stackedPreviewBases = @{}
# #7587 punkt 6: close-out-modulet (scriptniveau, saa funktionen kan testes udtrukket).
$script:CloseOutScript = Join-Path $PSScriptRoot 'merge-queue-closeout.mjs'
$script:ActiveMarkerScript = Join-Path $PSScriptRoot 'merge-queue-active-marker.mjs'

$PrNumbers = @($Pr -split '[,\s]+' | Where-Object { $_ } | ForEach-Object { [int]$_ })
if ($PrNumbers.Count -eq 0) { Write-Error "Ingen gyldige PR-numre i -Pr '$Pr'."; exit 1 }
$ExpectHeads = @{}
if ($ExpectHead) {
  $expectList = @($ExpectHead -split '[,\s]+' | Where-Object { $_ })
  if ($expectList.Count -ne $PrNumbers.Count -or @($expectList | Where-Object { $_ -notmatch '^[0-9a-f]{40}$' }).Count -gt 0) { Write-Error "-ExpectHead kraever een fuld SHA pr. PR i samme raekkefoelge som -Pr."; exit 1 }
  for ($i = 0; $i -lt $PrNumbers.Count; $i++) { $ExpectHeads["$($PrNumbers[$i])"] = $expectList[$i] }
}

if ($CodeRabbitNight -and ($Repo -ne 'NicolaiDolmer/CyclingZone' -or @($PrNumbers | Where-Object { $_ -notin @(7313) }).Count -gt 0)) {
  throw 'CodeRabbitNight er kun ejer-godkendt for #7313 i CyclingZone.'
}
# #5562: en koerende boelge blokerer ikke laengere alle merges - kun PR'er hvis
# filer overlapper boelgens aktive ownership (se assert-merge-allowed i
# wave-policy.mjs). En legacy/ulaeselig markoer eller en uden ownership
# blokerer stadig her, foer noget GitHub-kald.
function Get-WaveEvidenceFailure([object[]]$Output) {
  if (($Output -join "`n") -match 'WAVE_BOOT_IDENTITY_UNAVAILABLE') {
    return 'Windows boot-identitet kunne ikke laeses; merge-koeen er blokeret (ikke en afvist boelgelaas).'
  }
  if (($Output -join "`n") -match 'WAVE_PROCESS_SNAPSHOT_UNAVAILABLE') {
    return 'Windows procesbevis kunne ikke laeses; merge-koeen er blokeret.'
  }
  return $null
}
$wavePolicyOutput = @(& node (Join-Path $PSScriptRoot 'wave-policy.mjs') assert-merge-allowed --repo $Repo 2>&1)
$wavePolicyExit = $LASTEXITCODE
$waveEvidenceFailure = Get-WaveEvidenceFailure $wavePolicyOutput
if ($waveEvidenceFailure) { throw $waveEvidenceFailure }
$wavePolicyOutput | ForEach-Object { Write-Host $_ }
if ($wavePolicyExit -ne 0) { throw 'Aktiv boelgemarkoer: merge-koeen er blokeret.' }

function Get-PrCheckSnapshot([int]$number, [string]$head, [switch]$RequiredOnly) {
  $argsForChecks = @($Repo, "$number", $head)
  if ($RequiredOnly) { $argsForChecks += '--required' }
  try {
    $json = & node (Join-Path $PSScriptRoot 'lib/pr-checks.mjs') @argsForChecks
    if ($LASTEXITCODE -ne 0 -or -not $json) { return $null }
    return (($json -join '') | ConvertFrom-Json -ErrorAction Stop)
  } catch { return $null }
}

function Get-PrPlanEntry([int]$number) {
  # Read-only: PR-metadata + required-checks-status. Sikkert at koere i -DryRun.
  $checksExit = 0
  $checksSummary = "ukendt"
  $auditHead = $null
  $reviewDeadlineMs = 0
  $gateReason = $null
  $ownerGoBlocked = $false
  # Bind required checks and the review gate to the same HEAD as the audit and metadata.
  $startHead = ((Invoke-GhWithRetry @('pr', 'view', "$number", '--repo', $Repo, '--json', 'headRefOid', '--jq', '.headRefOid') -TolerateFailure) -join '').Trim()
  $snapshot = Get-PrCheckSnapshot $number $startHead
  $checksExit = 1
  if ($snapshot -and @($snapshot.required).Count -gt 0) {
    $blocked = @($snapshot.required | Where-Object { $_.bucket -notin @('pass', 'skipping') })
    if ($blocked.Count -eq 0) { $checksExit = 0 }
    elseif (@($blocked | Where-Object { $_.bucket -ne 'pending' }).Count -eq 0) { $checksExit = 8 }
  }
  # #4753: the production invariant is mandatory even before GitHub settings are updated.
  if ($checksExit -eq 0) {
    try {
      $allChecks = @($snapshot.all)
      # #7312: statusCheckRollup hides audits in skipped suites. REST is authoritative.
      $auditHead = ((Invoke-GhWithRetry @('pr', 'view', "$number", '--repo', $Repo, '--json', 'headRefOid', '--jq', '.headRefOid') -TolerateFailure) -join '').Trim()
      $leagueCode = 1
      if ($auditHead -match '^[0-9a-f]{40}$') {
        $auditJson = Invoke-GhWithRetry @('api', "repos/$Repo/commits/$auditHead/check-runs?check_name=league-size-invariant&filter=latest&per_page=100", '--paginate', '--slurp') -TolerateFailure
        if ($auditJson) {
          $auditPages = @(($auditJson -join '') | ConvertFrom-Json)
          $auditChecks = @($auditPages | ForEach-Object { $_.check_runs } | Where-Object { $null -ne $_ })
          $leagueCode = Get-LeagueRestCheckExitCode -Checks $auditChecks -HeadSha $auditHead
        }
      }
      # #6654: review-gate (rule 35) stopper koeen ogsaa foer ejeren goer den
      # required. Rod/mangler = stop, afventer = vent (scripts/lib/league-check.ps1).
      $gateCode = Get-ReviewGateCheckExitCode -Checks $allChecks
      if ($CodeRabbitNight) {
        $gateCode = 1
        $rabbitOutput = @(& node (Join-Path $PSScriptRoot 'lib/review-coderabbit-night.mjs') --pr "$number" --head $auditHead)
        $rabbitExit = $LASTEXITCODE
        if ($rabbitExit -eq 0 -and $rabbitOutput.Count -eq 1) {
          $rabbit = $rabbitOutput[0] | ConvertFrom-Json
          if ($rabbit.ok -and $rabbit.secondReviewer -eq 'CodeRabbit' -and $rabbit.headSha -eq $auditHead -and [long]$rabbit.expiresAt -gt 0) { $gateCode = 0; $reviewDeadlineMs = [long]$rabbit.expiresAt }
        }
        Write-Host "      PR #${number}: ejerautoriseret CodeRabbit-erstatning (kun #7313, udloeber 29/10 kl. 23)."
      }
      if ($gateCode -eq 1) { $gateReason = "review-gate-check roed eller mangler paa HEAD" }
      elseif ($gateCode -eq 8) { $gateReason = "review-gate-check afventer" }
      # #8944 punkt 1: groent check er ikke nok - evaluer gaten LIVE paa det pinnede hoved, saa
      # et Codex-fund der er kommet efter seneste gate-koersel aldrig merges (SKIP med aarsag).
      # -CodeRabbitNight (kun #7313, udloeb 29/10) har sin egen bindende erstatning ovenfor.
      if (-not $CodeRabbitNight -and $gateCode -eq 0) {
        $liveOutput = @(& node (Join-Path $PSScriptRoot "review-gate.mjs") merge-check --pr "$number" --head $auditHead --repo $Repo 2>$null)
        $live = Get-LiveReviewGateVerdict -Output $liveOutput -ExitCode $LASTEXITCODE -HeadSha $auditHead
        if ($live.code -ne 0) { $gateCode = 1; $gateReason = $live.reason }
      }
      # #9289 punkt 11: en spillervendt PR merges kun med ejerens merge-markoer, der gaelder
      # netop dette hoved (eller et tidligere hoved uden spillervendte aendringer siden).
      # Exit != 0 (ogsaa fejl) = blokeret, fail-closed. Logikken: scripts/lib/owner-go-sha.mjs.
      if (-not $CodeRabbitNight -and $gateCode -eq 0) {
        $ownerOut = @(& node (Join-Path $PSScriptRoot 'owner-go-check.mjs') --pr "$number" --head $auditHead --repo $Repo 2>$null)
        if ($LASTEXITCODE -ne 0) {
          $gateCode = 1
          $ownerGoBlocked = $true
          $gateReason = "ejer-go: " + (($ownerOut | ForEach-Object { "$_" }) -join ' ').Trim()
        }
      }
      $checksExit = $(if ($leagueCode -eq 1 -or $gateCode -eq 1) { 1 } elseif ($leagueCode -eq 8 -or $gateCode -eq 8) { 8 } else { 0 })
      if (-not $CodeRabbitNight -and @($allChecks | Where-Object { Test-TrustedReviewGateCheck $_ }).Count -eq 0) {
        Write-Host "      (PR #${number}: intet betroet review-gate paa HEAD - push et commit, skift en label eller koer node scripts/review-gate.mjs refresh --pr ${number}, #9055)" -ForegroundColor DarkYellow
      }
    } catch { $checksExit = 1 }
  }
  if ($checksExit -eq 0) { $checksSummary = "GROEN" }
  elseif ($checksExit -eq 8) { $checksSummary = "AFVENTER" }
  else { $checksSummary = "ROED/mangler" }
  if ($gateReason -and $checksExit -ne 0) { $checksSummary += " - $gateReason" }

  $filesJson = Invoke-GhWithRetry @('pr', 'view', "$number", '--repo', $Repo, '--json', 'files,changedFiles,title,mergeable,isDraft,headRefOid,mergeStateStatus') -TolerateFailure
  $touchesBackend = $false
  # Review #6357: Railway bygger paa ALT undtagen backend/railway.json's
  # watchPatterns-undtagelser (docs/, pr-screens/, superpowers/, .claude/, rod-*.md).
  # "Roerer ikke backend/" er altsaa ikke det samme som "deployer ikke Railway".
  $touchesRailway = $false
  # #6859: kun til at pege den skyldige PR i et merge-tog ud.
  $touchesVercel = $true
  $filesKnown = $false
  $needsMigration = $true
  $title = "(ukendt)"
  $mergeable = "UNKNOWN"
  $isDraft = $false
  $solo = $true
  $needRailway = $true
  $headSha = $null
  $mergeState = "UNKNOWN"
  if ($filesJson) {
    try {
      $parsed = ($filesJson -join "") | ConvertFrom-Json
      $title = $parsed.title
      $mergeable = $parsed.mergeable
      $isDraft = [bool]$parsed.isDraft
      if ($parsed.PSObject.Properties['headRefOid']) { $headSha = [string]$parsed.headRefOid }
      if ($parsed.PSObject.Properties['mergeStateStatus']) { $mergeState = [string]$parsed.mergeStateStatus }
      # Ejer 10/10 (valg B): klassifikationen bor i scripts/merge-queue-files.mjs
      # (node --test). Kun produktionskode er "backend"; tests/dev-scripts/
      # test-data venter ikke paa deploy-verifikation alene.
      # Codex P1 (#6861): `gh pr view --json files` er loftet ved 100 filer og har
      # kun destinationen ved omdoebninger. Den paginerede REST-liste giver alle
      # filer + previous_filename, saa `frontend/x` -> `docs/x` stadig tæller som
      # deploy-paavirkende. Er listen ufuldstaendig -> fail closed (afslutter toget).
      $restRows = Invoke-GhWithRetry @('api', "repos/$Repo/pulls/$number/files", '--paginate', '--jq', '.[] | [.filename, (.previous_filename // "")] | @tsv') -TolerateFailure
      $paths = @()
      $fileCount = 0
      foreach ($row in @($restRows)) {
        if (-not $row) { continue }
        $cols = ([string]$row) -split "`t"
        $fileCount++
        $paths += $cols[0]
        if ($cols.Count -gt 1 -and $cols[1]) { $paths += $cols[1] }
      }
      $changed = 0
      if ($parsed.PSObject.Properties['changedFiles']) { $changed = [int]$parsed.changedFiles }
      $listComplete = ($changed -gt 0) -and ($fileCount -ge $changed)
      $needsMigration = (-not $listComplete) -or (@($paths | Where-Object { $_ -cmatch '^database/[0-9]{4}-[^/]*\.sql$' }).Count -gt 0)
      $pathsJson = ConvertTo-Json -InputObject $paths -Compress
      $classJson = & node (Join-Path $PSScriptRoot 'merge-queue-files.mjs') $pathsJson
      if ($LASTEXITCODE -eq 0 -and $classJson) {
        $cls = ($classJson -join "") | ConvertFrom-Json
        $touchesBackend = [bool]$cls.touchesBackend
        $touchesRailway = [bool]$cls.touchesRailway
        if ($cls.PSObject.Properties['touchesVercel']) { $touchesVercel = [bool]$cls.touchesVercel }
        if ($cls.PSObject.Properties['solo']) { $solo = [bool]$cls.solo }
        if ($cls.PSObject.Properties['needRailway']) { $needRailway = [bool]$cls.needRailway }
        $filesKnown = $listComplete
      }
    } catch {}
  }
  # The audit and the metadata must describe the same HEAD, including a push during this read.
  if ($checksExit -eq 0 -and ($startHead -notmatch '^[0-9a-f]{40}$' -or $startHead -ne $headSha -or $auditHead -ne $headSha)) {
    $checksExit = 1
    $checksSummary = "ROED/HEAD skiftede under audit"
  }
  # Ukendt filliste maa aldrig batches stille uden deploy-verifikation.
  if (-not $filesKnown) { $touchesBackend = $true; $touchesRailway = $true; $touchesVercel = $true; $solo = $true; $needRailway = $true }

  [pscustomobject]@{
    number         = $number
    title          = $title
    checksExit     = $checksExit
    checksSummary  = $checksSummary
    touchesBackend = $touchesBackend
    touchesRailway = $touchesRailway
    touchesVercel  = $touchesVercel
    needsMigration = [bool]$needsMigration
    mergeable      = $mergeable
    isDraft        = $isDraft
    headSha        = $headSha
    reviewDeadlineUtc = if ($reviewDeadlineMs -gt 0) { [datetimeoffset]::FromUnixTimeMilliseconds($reviewDeadlineMs).ToString('o') } else { $null }
    mergeState     = $mergeState
    ownerGoBlocked = $ownerGoBlocked
    solo           = $solo
    needRailway    = $needRailway
  }
}

function Get-PrMergeCategory([int]$number) {
  # #5508: read-only, sikkert i -DryRun. Kalder den rene Node-klassifikator, som
  # selv laeser PR'en via gh (labels + filer + body). Returnerer altid en streng;
  # en fejl bliver til "ukendt (...)" og stopper ALDRIG koeen - klassifikationen
  # er information, ikke en gate (hard rule 35 siger "logge kategorien").
  try {
    $line = & node (Join-Path $PSScriptRoot 'merge-queue-classify.mjs') --pr "$number" --repo $Repo 2>&1
    if ($LASTEXITCODE -ne 0 -or -not $line) { return "ukendt (klassifikator exit $LASTEXITCODE)" }
    return (($line | ForEach-Object { "$_" }) -join ' ').Trim()
  } catch {
    return "ukendt (klassifikator fejlede: $($_.Exception.Message))"
  }
}

function Set-PrOwnerGoMarker([int]$number, [string]$classification) {
  # Best-effort: en fejl her stopper aldrig koeen. Klassifikatoren returnerer
  # "klaebende: ..." naar markoeren allerede findes, saa den skrives kun een gang.
  if ($classification -like '*klaebende*') { return }
  $marker = '<!-- merge-queue-category: ejer-go -->'
  try {
    & gh pr comment $number --repo $Repo --body "$marker`nmerge-koe: $classification (klaebende, hard rule 35)" 2>&1 | Out-Null
  } catch {
    Write-Host "      (kunne ikke skrive ejer-go-markoer: $($_.Exception.Message))" -ForegroundColor DarkGray
  }
}

function Get-PrDraftState([int]$number) {
  # Let, dedikeret laesning af draft-status - IKKE et fuldt Get-PrPlanEntry-kald
  # (som ogsaa slaar checks og league-regler op), fordi denne kaldes FOERST i
  # loopet, foer der ventes paa noget som helst.
  #
  # CodeRabbit (denne PR): fejler gh-kaldet eller JSON-parsingen, maa
  # tilstanden ALDRIG stille laeses som "ikke draft" - saa ville koeen glide
  # forbi netop den PR den ikke kunne verificere og vente forgaeves paa
  # etape-tick-vinduet alligevel (samme fejlklasse guarden findes for at
  # forhindre). Returnerer derfor $true/$false/$null (ukendt) - kalderen
  # stopper koeen for BAADE $true og $null.
  $viewJson = Invoke-GhWithRetry @('pr', 'view', "$number", '--repo', $Repo, '--json', 'isDraft') -TolerateFailure
  if (-not $viewJson) { return $null }
  try {
    $parsed = ($viewJson -join "") | ConvertFrom-Json
    return [bool]$parsed.isDraft
  } catch { return $null }
}

# #4919: etape-tick hver hele time - merg aldrig i HH:57..HH:03 (ren funktion,
# testet i scripts/merge-queue-train.test.mjs).
function Test-InMergeTickWindow([int]$Minute) {
  return ($Minute -ge 57) -or ($Minute -le 3)
}

# #6859: merge-tog som standard. Merger PR nr. $Index (0-baseret) videre uden at
# vente, naar der er en naeste PR og toget (inkl. denne) er under -MaxBatch.
# -NoBatch er undtagelsen: hver PR faar sit eget deploy og sin egen verify.
# Codex P1 (#6861): deploy-verify udleder Vercel/Railway/cron-krav af den
# verificerede SHA's EGEN diff. Et tog maa derfor hoejst indeholde een
# deploy-paavirkende PR, og den skal vaere den sidste: efter en sadan PR
# slutter toget altid, saa tip-SHA'ens diff daekker hele togets deploy-krav.
function Test-MergeWithNext([bool]$NoBatch, [int]$Index, [int]$Count, [int]$TrainSize, [int]$MaxBatch, [bool]$EntryDeploys = $false) {
  return (-not $NoBatch) -and (-not $EntryDeploys) -and ($Index + 1 -lt $Count) -and (($TrainSize + 1) -lt $MaxBatch)
}

function Wait-OutOfMergeTickWindow {
  while ($true) {
    $now = Get-Date
    $minute = $now.Minute
    $inWindow = Test-InMergeTickWindow $minute
    if (-not $inWindow) { return }

    if ($minute -ge 57) {
      $target = (Get-Date -Minute 0 -Second 0 -Millisecond 0).AddHours(1).AddMinutes(4)
    } else {
      $target = (Get-Date -Minute 0 -Second 0 -Millisecond 0).AddMinutes(4)
    }
    Write-Host ("  [etape-tick] Inden for HH:57-HH:03 - venter til {0}." -f $target.ToString("HH:mm")) -ForegroundColor Yellow
    if ($DryRun) {
      Write-Host "  [dry-run] ville vente til $($target.ToString('HH:mm')) - simulerer videre uden reel sleep." -ForegroundColor DarkGray
      return
    }
    $sleepSec = [int](($target - (Get-Date)).TotalSeconds)
    if ($sleepSec -gt 0) { Start-Sleep -Seconds $sleepSec }
  }
}

function Wait-ForWorkflowRun {
  param(
    [string] $WorkflowFile,
    [string] $Sha,
    [int] $TimeoutMinutes,
    [string] $Label,
    [string] $SuccessJob = '',
    # #6859: haenger-alarm (0 = slaaet fra). Sat af kalderen til -StallMinutes.
    [double] $StallMinutes = 0,
    [scriptblock] $Now = { Get-Date },
    [scriptblock] $Pause = { param($Seconds) Start-Sleep -Seconds $Seconds }
  )
  if ($DryRun) {
    Write-Host "  [dry-run] ville vente paa '$Label' ($WorkflowFile) for $Sha (op til $TimeoutMinutes min)." -ForegroundColor DarkGray
    return $true
  }

  $script:workflowRunState = 'pending'
  $deadline = (& $Now).AddMinutes($TimeoutMinutes)
  # #6859: fremskridt = en ny observation (koersel oprettet, status eller et
  # job-/trin-skift). Samme observation i -StallMinutes = STALL.
  $stallSince = & $Now
  $runId = $null
  while ((& $Now) -lt $deadline -and -not $runId) {
    $runsJson = Invoke-GhWithRetry @('run', 'list', '--repo', $Repo, '--workflow', $WorkflowFile, '--branch', 'main', '--limit', '10', '--json', 'databaseId,headSha,status,conclusion') -TolerateFailure
    if ($runsJson) {
      try {
        $runs = ($runsJson -join "") | ConvertFrom-Json
        $match = $runs | Where-Object { $_.headSha -eq $Sha } | Select-Object -First 1
        if ($match) { $runId = $match.databaseId }
      } catch {}
    }
    if (-not $runId) {
      if ($StallMinutes -gt 0 -and ((& $Now) - $stallSince).TotalMinutes -ge $StallMinutes) {
        $script:queueStall = "'$Label': ingen koersel oprettet for $Sha"
        return $false
      }
      Write-Host "  ... venter paa at '$Label'-koerslen for $Sha bliver oprettet ..." -ForegroundColor DarkGray
      & $Pause 15
    }
  }

  if (-not $runId) {
    Write-Host "  [FEJL] Fandt ingen '$Label'-koersel for $Sha inden for $TimeoutMinutes min." -ForegroundColor Red
    return $false
  }

  Write-Host "  Venter paa '$Label' (run $runId) for $Sha ..."
  # 13/10: `gh run watch --exit-status` exiter ogsaa != 0 ved GitHub-API-fejl (HTTP 502),
  # og det blev to gange laest som "main roed" mens koerslen stadig stod queued/groen.
  # Derfor afgoeres udfaldet af koerslens EGEN status/conclusion (med retry), og vi
  # venter videre saa laenge den ikke er completed.
  # #6859: polling i stedet for det blokerende `gh run watch`, saa koeen kan se
  # om koerslen rykker sig (haenger-alarm). Udfaldet afgoeres som foer.
  $ok = $false
  $stallSig = $null
  $stallSince = & $Now
  while ((& $Now) -lt $deadline) {
    $viewJson = Invoke-GhWithRetry @('run', 'view', "$runId", '--repo', $Repo, '--json', 'headSha,status,conclusion,jobs') -TolerateFailure
    $run = $null
    if ($viewJson) { try { $run = ($viewJson -join "") | ConvertFrom-Json } catch {} }
    if (($WorkflowFile -eq 'auto-migrate.yml' -or $SuccessJob) -and $run -and $run.headSha -ne $Sha) {
      $script:workflowRunState = 'blocked'
      Write-Host "  [STOP] '$Label': workflow SHA matcher ikke $Sha." -ForegroundColor Red
      return $false
    }
    if ($run -and $run.status -eq 'completed') {
      $ok = ($run.conclusion -eq 'success')
      $script:workflowRunState = if ($ok) { 'success' } elseif ($run.conclusion -eq 'failure') { 'failure' } else { 'blocked' }
      break
    }
    if ($SuccessJob -and $run) {
      $finished = @($run.jobs | Where-Object { $_.status -eq 'completed' })
      $failed = $finished | Where-Object { $_.conclusion -notin @('success', 'skipped', 'neutral') } | Select-Object -First 1
      if ($failed) {
        $script:workflowRunState = if ($failed.conclusion -eq 'failure') { 'failure' } else { 'blocked' }
        Write-Host "  '$Label' job '$($failed.name)' afsluttet med $($failed.conclusion)."
        break
      }
      $job = $finished | Where-Object { $_.name -eq $SuccessJob } | Select-Object -First 1
      if ($job -and $job.conclusion -eq 'success') {
        $ok = $true
        $script:workflowRunState = 'success'
        break
      }
    }
    $sig = "ulaeselig"
    if ($run) {
      $sig = "$($run.status)"
      try {
        foreach ($j in @($run.jobs)) { $sig += "|$($j.name):$($j.status):$($j.conclusion):$(@($j.steps | Where-Object { $_.status -eq 'completed' }).Count)" }
      } catch {}
    }
    if ($sig -ne $stallSig) { $stallSig = $sig; $stallSince = & $Now }
    elseif ($StallMinutes -gt 0 -and ((& $Now) - $stallSince).TotalMinutes -ge $StallMinutes) {
      $script:queueStall = "'$Label' (run $runId): ingen job- eller trin-skift (status: $(($sig -split '\|')[0]))"
      return $false
    }
    Write-Host "  ... '$Label' (run $runId) er ikke faerdig endnu (status: $(($sig -split '\|')[0])); venter videre ..." -ForegroundColor DarkGray
    & $Pause 20
  }
  if ($ok) {
    Write-Host "  [ok] '$Label' groen for $Sha." -ForegroundColor Green
  } elseif ($script:workflowRunState -eq 'failure') {
    Write-Host "  [FEJL] '$Label' ROED for $Sha (run $runId, completed/failure)." -ForegroundColor Red
  } elseif ($script:workflowRunState -eq 'blocked') {
    Write-Host "  [STOP] '$Label' afsluttet uden success for $Sha (run $runId, conclusion: $($run.conclusion))." -ForegroundColor Yellow
  } else {
    Write-Host "  [VENT] '$Label' endnu ikke verificeret for $Sha (run $runId): timeout efter $TimeoutMinutes min." -ForegroundColor Yellow
  }
  return $ok
}

function Wait-ForDeployVerification {
  param(
    [string] $Sha,
    [int] $TimeoutMinutes,
    [int] $MaxReruns = 2,
    [scriptblock] $Now = { [DateTime]::UtcNow },
    [scriptblock] $Pause = { param($Seconds) Start-Sleep -Seconds $Seconds },
    [string] $ClassifierPath = (Join-Path $PSScriptRoot 'ci/deploy-verification-state.mjs'),
    # #6859: haenger-alarm (0 = slaaet fra); 'stalled' + $script:queueStall.
    [double] $StallMinutes = 0
  )
  if ($DryRun) { return 'pending' }
  $deadline = (& $Now).AddMinutes($TimeoutMinutes)
  $stallSig = $null
  $stallSince = & $Now
  $runId = $null
  $minimumAttempt = 1
  $reruns = 0
  $lastState = 'unknown'
  $settleReads = 0
  $runFile = [IO.Path]::GetTempFileName()
  $jobsFile = [IO.Path]::GetTempFileName()
  try {
    while ((& $Now) -lt $deadline) {
      if (-not $runId) {
        $runsJson = Invoke-GhWithRetry @('run', 'list', '--repo', $Repo, '--workflow', 'deploy-verify.yml', '--branch', 'main', '--limit', '20', '--json', 'databaseId,headSha') -TolerateFailure
        if ($runsJson) {
          try {
            $matches = @(($runsJson -join "") | ConvertFrom-Json | Where-Object { $_.headSha -eq $Sha })
            if ($matches.Count -gt 0) { $runId = $matches[0].databaseId }
          } catch { Write-Host 'Deploy verify: run lookup unavailable; no verification claimed.' -ForegroundColor Yellow }
        }
        if (-not $runId) {
          if ($StallMinutes -gt 0 -and ((& $Now) - $stallSince).TotalMinutes -ge $StallMinutes) {
            $script:queueStall = "Deploy verify: ingen koersel oprettet for $Sha"
            return 'stalled'
          }
          & $Pause 15; continue
        }
      }
      $runJson = Invoke-GhWithRetry @('api', "repos/$Repo/actions/runs/$runId") -TolerateFailure
      if (-not $runJson) { return 'unknown' }
      try { $run = ($runJson -join "") | ConvertFrom-Json }
      catch { return 'unknown' }
      if ($run.head_sha -ne $Sha -or -not $run.run_attempt) { return 'unknown' }
      # #6859: ingen genvej paa koerslens samlede conclusion - den er ogsaa roed
      # naar kun det ikke-blokerende cron-bevis fejlede. Release-jobbets egen
      # conclusion afgoer (scripts/ci/deploy-verification-state.mjs).
      $jobsJson = if ($run.run_attempt -ge $minimumAttempt) {
        Invoke-GhWithRetry @('api', "repos/$Repo/actions/runs/$runId/attempts/$($run.run_attempt)/jobs?per_page=100") -TolerateFailure
      } else { '{"jobs":[]}' }
      if (-not $jobsJson) { return 'unknown' }
      [IO.File]::WriteAllText($runFile, ($runJson -join ""))
      [IO.File]::WriteAllText($jobsFile, ($jobsJson -join ""))
      $state = (& node $ClassifierPath $runFile $jobsFile $Sha $minimumAttempt | Out-String).Trim()
      $lastState = $state
      $script:lastDeployEvidence = @(($runJson -join ""), ($jobsJson -join ""))
      if ($state -eq 'released') {
        Write-Host "  Deploy live + smoke groen (run $runId, attempt $($run.run_attempt)). Cron-beviset koerer i sit eget job og alarmerer selv (PR-kommentar + Discord-ops); koeen venter ikke paa det." -ForegroundColor Green
        $script:handedOffRuns = @($script:handedOffRuns) + $runId
        return 'released'
      }
      if ($state -eq 'deferred') {
        Write-Host "  AFVENTER CHECK-IN for lange kadencer (run $runId, attempt $($run.run_attempt)); se job + sidste check-in i workflow-summary. Ingen automatisk genkoersel." -ForegroundColor Yellow
        return 'deferred'
      }
      # GitHub kan melde et job 'completed', før job-trinnene er skrevet færdigt.
      # Et 'unknown' lige efter afslutningen er derfor ofte forbigaaende (8/10:
      # #6353 stoppede koeen, samme data gav 'deferred' sekunder senere). Laes
      # igen hoejst 3 gange, foer 'unknown' faar lov at stoppe koeen. #6859:
      # release-jobbet slutter mens koerslen stadig koerer (cron-bevis), saa
      # det gaelder uanset koerslens status.
      if ($state -eq 'unknown' -and $settleReads -lt 3) {
        $settleReads++
        Write-Host "  Deploy verify: job-data for run $runId er endnu ikke faerdigskrevet; laeser igen om 15 s ($settleReads/3)." -ForegroundColor DarkGray
        & $Pause 15
        continue
      }
      if ($state -eq 'verified' -or $state -eq 'failed' -or $state -eq 'unknown') { return $state }
      # #6859: fremskridt = nyt attempt, ny koersels-status, ny tilstand eller et
      # job-/trin-skift. Samme observation i -StallMinutes = STALL, ikke timeout.
      $sig = "$($run.run_attempt)|$($run.status)|$state"
      try {
        foreach ($j in @((($jobsJson -join "") | ConvertFrom-Json).jobs)) { $sig += "|$($j.name):$($j.status):$($j.conclusion):$(@($j.steps | Where-Object { $_.status -eq 'completed' }).Count)" }
      } catch {}
      if ($sig -ne $stallSig) { $stallSig = $sig; $stallSince = & $Now }
      elseif ($StallMinutes -gt 0 -and ((& $Now) - $stallSince).TotalMinutes -ge $StallMinutes) {
        $script:queueStall = "Deploy verify (run $runId, attempt $($run.run_attempt)): '$state' uden job- eller trin-skift"
        return 'stalled'
      }
      if ($state -eq 'pending') {
        if ($reruns -ge $MaxReruns) { return 'pending' }
        # #6859: release-jobbet er faerdigt, men koerslen (de skippede
        # efterfoelgende jobs) kan stadig vaere i gang; en rerun af en koerende
        # koersel afvises af GitHub. Vent til den er completed.
        if ($run.status -ne 'completed') { & $Pause 15; continue }
        Write-Host "  AFVENTER deploy (run $runId, attempt $($run.run_attempt)); genkoerer samme run, ikke naeste merge." -ForegroundColor Yellow
        Invoke-GhWithRetry @('run', 'rerun', "$runId", '--repo', $Repo) | Out-Null
        $minimumAttempt = [int]$run.run_attempt + 1
        $reruns++
      } elseif ($state -ne 'waiting') { return 'unknown' }
      & $Pause 15
    }
    if ($lastState -eq 'waiting' -or $lastState -eq 'pending') { return 'pending' }
    return 'unknown'
  } finally {
    Remove-Item -LiteralPath $runFile, $jobsFile -ErrorAction SilentlyContinue
  }
}

# #6318: 'deferred' = korte cron-kadencer (<= 30 min) bevist, lange afventer
# check-in. Det vises, men stopper ikke koeen. Alt andet end verified/deferred/
# pending er fail-closed stop.
# #6487: 'released' = deploy + smoke groen, cron-beviset overladt til koerslen.
# #6859 (ejer 18/10), #9031 (ejer 3/12): STALL-alarmen pinger ikke laengere Discord
# (et staaet merge-tog rammer ikke spillerne). Den samles som kommentar paa
# digest-issuet #9056, som SessionStart-hooken viser for Claude-sessionerne.
# En fejlet kommentar stopper aldrig noget; STALL staar altid i konsollen.
function Send-QueueStallAlarm {
  param(
    [string] $Message,
    # Review-note #9066: kaldet har en frist paa 30 s, saa et haengende net aldrig holder STALL-stoppet.
    [scriptblock] $Post = { param($Body)
      $job = Start-Job -ScriptBlock { param($B) $B | gh issue comment 9056 --repo NicolaiDolmer/CyclingZone --body-file - | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'gh issue comment fejlede' } } -ArgumentList $Body
      try {
        if (-not (Wait-Job $job -Timeout 30)) { throw 'gh issue comment timeout (30 s)' }
        Receive-Job $job -ErrorAction Stop | Out-Null
      } finally { Remove-Job $job -Force -ErrorAction SilentlyContinue }
    }
  )
  $body = "<!-- owner-alert-digest -->`n**merge-queue** - $Message"
  try {
    & $Post $body
    Write-Host "  STALL er samlet i digest-issuet #9056 (ingen Discord-ping)." -ForegroundColor DarkYellow
    return 'sent'
  } catch {
    Write-Host "  (STALL kunne ikke skrives til digest-issuet; kun meldt her i konsollen.)" -ForegroundColor DarkYellow
    return 'failed'
  }
}

# #6859: STALL-linje + alarm + stop. Kaldes kun fra hovedforloebet, naar en
# vente-funktion har sat $script:queueStall. Exit 1 = stop (som roed main).
function Stop-QueueStall {
  $merged = (@($script:batchMerged) | ForEach-Object { "#$_" }) -join ', '
  Write-Host "STALL: $($script:queueStall). Intet fremskridt i $StallMinutes min - koeen stopper i stedet for at vente til timeout." -ForegroundColor Red
  if ($merged) { Write-Host "  Allerede merget uden faerdig verifikation: $merged. Tjek koerslen foer naeste merge." -ForegroundColor Red }
  $note = if ($merged) { " Merget uden faerdig verifikation: $merged." } else { '' }
  Send-QueueStallAlarm -Message ("Merge-koe STALL: $($script:queueStall). Intet fremskridt i $StallMinutes min; koeen er stoppet.$note") | Out-Null
  exit 1
}

# #7587 punkt 6: close-out efter et VERIFICERET tog (scripts/merge-queue-closeout.mjs):
# SHA-kommentar paa hvert Refs/Closes-issue i PR-body, claude:todo -> claude:done for
# baade Closes og Refs (#7782) medmindre PR-teksten siger bag slukket kontakt,
# og een udskrevet NOW-linje pr. tog (orkestratoren committer den).
# Idempotent via skjult markoer pr. (PR, issue). Fail-soft: en fejl her aendrer aldrig
# koeens udfald. -DryRun sender --dry-run: laeser, skriver intet.
function Invoke-TrainCloseOut {
  param(
    [object[]] $Entries,
    [bool] $DeployVerified = $true,
    [string] $ScriptPath = $script:CloseOutScript,
    [string] $Phase = 'run'
  )
  try {
    $items = @($Entries | Where-Object { $null -ne $_ } | ForEach-Object {
      [ordered]@{ number = [int]$_.number; sha = $(if ($_.sha) { [string]$_.sha } else { $null }) }
    })
    if ($items.Count -eq 0) { return }
    $nodeArgs = @($ScriptPath, $Phase, '--train', (ConvertTo-Json -InputObject $items -Compress), '--repo', $Repo)
    if ($DryRun) { $nodeArgs += '--dry-run' }
    if (-not $DeployVerified) { $nodeArgs += '--no-deploy' }
    $out = @(& node @nodeArgs 2>&1)
    $code = $LASTEXITCODE
    foreach ($line in $out) { Write-Host "  $line" -ForegroundColor DarkCyan }
    if ($code -ne 0) { Write-Host "  (close-out exit ${code}: merge og verifikation er uaendrede; koer scripts/merge-queue-closeout.mjs manuelt)" -ForegroundColor DarkYellow }
    # #8346 (Codex P1, PR #8353): patch notes-nummereringen laver et NYT main-commit efter
    # togets verifikation. Dets SHA gives tilbage til kalderen, som verificerer det.
    $patchNotesSha = $null
    foreach ($line in $out) { if ("$line".Trim() -match '^PATCH-NOTES-SHA: ([0-9a-f]{40})$') { $patchNotesSha = $Matches[1] } }
    return $patchNotesSha
  } catch {
    Write-Host '  (close-out fejlede; merget er stadig verificeret. Koer scripts/merge-queue-closeout.mjs manuelt.)' -ForegroundColor DarkYellow
  }
}

# #8346 (Codex P1, PR #8353; AGENTS regel 20): patch notes-commit'et fra close-out er et nyt
# main-commit med spillersynlig tekst (frontend/ = Vercel-deploy). Close-out er foerst faerdig,
# naar datatesten og deploy-verifikation er groenne for netop den SHA. Mangler datatesten, bruges hele CI.
function Confirm-PatchNotesCommit([string]$Sha) {
  $short = $Sha.Substring(0, [Math]::Min(8, $Sha.Length))
  Write-Host "  Patch notes-commit ${short}: verificerer patch notes-CI + deploy for det nye main-commit, foer close-out er faerdig." -ForegroundColor Cyan
  # Egne variabelnavne: merge-queue-train.test.mjs laeser togets foerste `$ciOk`/`$gate`-blok som tekst.
  $patchCiOk = Wait-ForWorkflowRun -WorkflowFile 'ci.yml' -Sha $Sha -TimeoutMinutes $CiTimeoutMinutes -Label "CI (main) patch notes $short" -SuccessJob 'patch-notes-numbering' -StallMinutes $StallMinutes
  if (-not $patchCiOk) {
    if ($script:queueStall) { Stop-QueueStall }
    if ($script:workflowRunState -eq 'failure') {
      Write-Host "STOP: patch notes-CI er ROED for patch notes-commit $short. Fix main FOER naeste merge i koeen." -ForegroundColor Red
    } else {
      Write-Host "STOP: patch notes-CI er endnu ikke verificeret groen for patch notes-commit $short. Kontroller koerslen foer naeste merge." -ForegroundColor Yellow
    }
    exit 1
  }
  $patchDeployState = Wait-ForDeployVerification -Sha $Sha -TimeoutMinutes $DeployVerifyTimeoutMinutes -StallMinutes $StallMinutes
  if ($patchDeployState -eq 'stalled') { Stop-QueueStall }
  $patchGate = Get-DeployGateAction $patchDeployState
  if ($patchGate -eq 'pending') {
    Write-Host "AFVENTER: deploy-verifikation for patch notes-commit $short er ikke faerdig. Ingen naeste merge." -ForegroundColor Yellow
    exit 75
  }
  if ($patchGate -ne 'continue') {
    Write-Host "STOP: deploy-verifikation for patch notes-commit $short er $patchDeployState. Ingen naeste merge uden positivt bevis." -ForegroundColor Red
    exit 1
  }
  Write-Host "  [ok] patch notes-commit ${short}: patch notes-CI + deploy-verifikation groenne." -ForegroundColor Green
}

# #7587: tog-markoer (.claude/run/merge-queue-active.json, scripts/merge-queue-active-marker.mjs),
# som Stop-hooken laeser. -DryRun skriver ingen. Fail-soft: en fejl her stopper aldrig koeen.
function Invoke-ActiveMarker([string[]]$MarkerArgs) {
  if ($DryRun) { return }
  try { & node $script:ActiveMarkerScript @MarkerArgs --pid "$PID" 2>&1 | Out-Null } catch {}
}

function Get-DeployGateAction([string]$State) {
  if ($State -eq 'verified' -or $State -eq 'deferred' -or $State -eq 'released') { return 'continue' }
  if ($State -eq 'pending') { return 'pending' }
  return 'stop'
}

# --- 1. Indledende oversigt (read-only, ét kald pr. PR) ---------------------
Write-Host "=== merge-queue $(if ($DryRun) { '[DRY-RUN - gennemgaar hele koeen, merger intet]' } else { '[EXECUTE]' }) ===" -ForegroundColor Cyan
Write-Host "Repo: $Repo   Raekkefoelge: $($PrNumbers -join ' -> ')"
Write-Host ""

$plan = @()
foreach ($n in $PrNumbers) { $plan += Get-PrPlanEntry $n }

$plan | ForEach-Object {
  $backendTxt = if ($_.touchesBackend) { "ja (venter paa Railway+Deploy verify)" } else { "nej (venter mindst ${MinWaitMinutesNoBackend}min)" }
  Write-Host ("  PR #{0}: checks={1}  backend/={2}  mergeable={3}  draft={4}" -f $_.number, $_.checksSummary, $backendTxt, $_.mergeable, $_.isDraft)
  Write-Host ("      $($_.title)") -ForegroundColor DarkGray
  # #5508 / AGENTS.md hard rule 35: kategori (a)/(b)/(c) eller "kraever ejer-go".
  # KUN information i oversigten - koeen merger praecis som foer, uanset kategori.
  # Logikken ligger i scripts/merge-queue-classify.mjs (ren Node, node --test);
  # dette script viser kun linjen. Fejler node-kaldet, vises det som ukendt.
  $classification = Get-PrMergeCategory $_.number
  # Ejer 4/10: ejer-go er klaebende. Foerste ejer-go-klassifikation skrives som
  # markoer paa PR'en, saa en senere omformulering af body ikke kan loefte den til
  # (a)-(c). Ogsaa i -DryRun: markoeren er metadata, ikke en merge. Slet den aldrig.
  if ($classification -like 'EJER-GO*') { Set-PrOwnerGoMarker $_.number $classification }
  $classColor = if ($classification -like 'KATEGORI *') { 'Green' } elseif ($classification -like 'EJER-GO*') { 'Yellow' } else { 'DarkGray' }
  Write-Host ("      merge-regel: $classification") -ForegroundColor $classColor
}
Write-Host ""

# --- 2. Gennemgang/udfoerelse af koeen sekventielt --------------------------
# KOERER I BEGGE TILSTANDE: -DryRun gaar gennem noejagtig samme trin (inkl.
# et FRISKT checks-genkald pr. PR - status fra sektion 1 kan vaere foraeldet
# hvis koeen ventede laenge) og standser paa PRAECIS samme punkt som en rigtig
# koersel ville - den eneste forskel er at intet mutations-kald (merge/wait-
# for-workflow) reelt udfoeres. Det goer -DryRun til en aekte forhaandsvisning
# af hvor koeen ville standse, ikke kun et statisk snapshot fra start.
$script:batchMerged = @()
$script:batchRailway = $false
$script:batchBackend = $false
# Codex P1 (#6861 runde 3): ogsaa Vercel-kravet afgoer deploy-verifikationen (AGENTS regel 20).
$script:batchVercel = $false
$script:lastMergedSha = $null
$script:dryBatchSize = 0
$script:batchShas = @()
$script:handedOffRuns = @()
# #6859: togets PR'er (nummer, merge-SHA, fil-klassifikation) og CI pr. SHA.
$script:trainEntries = @()
$script:ciResults = @{}
$script:lastDeployEvidence = $null
# #6859: aarsagen naar et trin haenger (sat af vente-funktionerne, se Stop-QueueStall).
$script:queueStall = $null
if ($NoBatch) {
  Write-Host "  -NoBatch: hver PR faar sit eget deploy og sin egen verify (undtagelsen; standard er merge-tog, #6859)." -ForegroundColor DarkYellow
}

# #6487/#6859: koersler koeen allerede er frigivet paa. Roede "Release checks"
# stopper koeen foer naeste merge; koerende checks venter vi ikke paa (koerslen
# kommenterer og alarmerer selv). Et roedt cron-bevis stopper ALDRIG koeen (ejer
# 18/10): det alarmerer via report-jobbet. Afgoeres paa JOB-niveau af
# scripts/ci/deploy-verification-state.mjs --handed-off; ulaeselig = stop.
# Returnerer en liste af fejlede run-id'er; tom liste = fortsaet.
function Get-FailedHandedOffRuns {
  param(
    [string] $ClassifierPath = (Join-Path $PSScriptRoot 'ci/deploy-verification-state.mjs'),
    [double] $WaitMinutes = 0,
    [int] $PollSeconds = 20,
    # #6859: haenger-alarm (0 = slaaet fra). Koerende checks uden job-/trin-skift
    # i saa mange minutter = STALL ($script:queueStall), ikke stille ventetid.
    # Default = scriptets -StallMinutes (uden det, fx udtrukket i en test: 0).
    [double] $StallMinutes = $script:StallMinutes
  )
  $failed = @()
  $deadline = (Get-Date).AddMinutes($WaitMinutes)
  foreach ($id in @($script:handedOffRuns)) {
   $stallSig = $null
   $stallSince = Get-Date
   while ($true) {
    $json = Invoke-GhWithRetry @('api', "repos/$Repo/actions/runs/$id") -TolerateFailure
    if (-not $json) { $failed += "$id (ulaeselig)"; break }
    try { $r = ($json -join "") | ConvertFrom-Json } catch { $failed += "$id (ulaeselig)"; break }
    $jobsJson = Invoke-GhWithRetry @('api', "repos/$Repo/actions/runs/$id/attempts/$($r.run_attempt)/jobs?per_page=100") -TolerateFailure
    if (-not $jobsJson) { $failed += "$id (ulaeselig)"; break }
    $runFile = [IO.Path]::GetTempFileName()
    $jobsFile = [IO.Path]::GetTempFileName()
    try {
      [IO.File]::WriteAllText($runFile, ($json -join ""))
      [IO.File]::WriteAllText($jobsFile, ($jobsJson -join ""))
      $verdict = (& node $ClassifierPath --handed-off $runFile $jobsFile | Out-String).Trim()
    } finally {
      Remove-Item -LiteralPath $runFile, $jobsFile -ErrorAction SilentlyContinue
    }
    # Codex P2 (#6861): koerende Release checks er IKKE groenne. Vent paa dem op
    # til -WaitMinutes; haenger de stadig, er det et stop (aldrig stille gennem).
    if ($verdict -eq 'running') {
      if ($WaitMinutes -le 0) { break }
      $sig = "$($r.run_attempt)|$($r.status)"
      try {
        foreach ($j in @((($jobsJson -join "") | ConvertFrom-Json).jobs)) { $sig += "|$($j.name):$($j.status):$($j.conclusion):$(@($j.steps | Where-Object { $_.status -eq 'completed' }).Count)" }
      } catch {}
      if ($sig -ne $stallSig) { $stallSig = $sig; $stallSince = Get-Date }
      elseif ($StallMinutes -gt 0 -and ((Get-Date) - $stallSince).TotalMinutes -ge $StallMinutes) {
        $script:queueStall = "Release checks (run $id): ingen job- eller trin-skift"
        $failed += "$id (STALL: release checks uden fremskridt i $StallMinutes min)"
        break
      }
      if ((Get-Date) -lt $deadline) { Start-Sleep -Seconds $PollSeconds; continue }
      $failed += "$id (release checks ikke faerdige efter $WaitMinutes min)"
      break
    }
    if ($verdict -ne 'ok') { $failed += "$id ($verdict)" }
    break
   }
  }
  return $failed
}

# #6859: peg den skyldige PR i et roedt merge-tog ud (scripts/merge-queue-train.mjs).
# Kun information og et stop - ingen revert eller deploy af mellemtilstande (et
# prod-indgreb kraever ejer-go). Fejler klassifikationen, vises hele toget.
function Get-TrainFailedTarget {
  param([string] $ClassifierPath = (Join-Path $PSScriptRoot 'ci/deploy-verification-state.mjs'))
  if (-not $script:lastDeployEvidence -or @($script:lastDeployEvidence).Count -ne 2) { return 'unknown' }
  $runFile = [IO.Path]::GetTempFileName()
  $jobsFile = [IO.Path]::GetTempFileName()
  try {
    [IO.File]::WriteAllText($runFile, $script:lastDeployEvidence[0])
    [IO.File]::WriteAllText($jobsFile, $script:lastDeployEvidence[1])
    $target = (& node $ClassifierPath --failed-target $runFile $jobsFile | Out-String).Trim()
    if ($target -in @('vercel', 'railway', 'smoke')) { return $target }
    return 'unknown'
  } catch { return 'unknown' }
  finally { Remove-Item -LiteralPath $runFile, $jobsFile -ErrorAction SilentlyContinue }
}

function Write-TrainCulprit([string]$Failure) {
  $entries = @($script:trainEntries)
  if ($entries.Count -eq 0) { return }
  $prs = @($entries | ForEach-Object {
    $ok = $null
    if ($script:ciResults.ContainsKey($_.sha)) { $ok = $script:ciResults[$_.sha] }
    [ordered]@{ number = $_.number; ciOk = $ok; touchesBackend = $_.touchesBackend; touchesRailway = $_.touchesRailway; touchesVercel = $_.touchesVercel }
  })
  $inputJson = ConvertTo-Json -InputObject ([ordered]@{ failure = $Failure; prs = $prs }) -Depth 4 -Compress
  $result = $null
  try {
    $out = & node (Join-Path $PSScriptRoot 'merge-queue-train.mjs') culprit $inputJson
    if ($LASTEXITCODE -eq 0 -and $out) { $result = ($out -join "") | ConvertFrom-Json }
  } catch { $result = $null }
  if (-not $result) {
    Write-Host ("  Skyldig PR: kunne ikke afgoeres. Toget: {0}." -f (($entries | ForEach-Object { "#$($_.number)" }) -join ', ')) -ForegroundColor Red
    return
  }
  $suspects = (@($result.suspects) | ForEach-Object { "#$_" }) -join ', '
  if ($null -ne $result.culprit) {
    Write-Host "  Skyldig PR: #$($result.culprit) ($($result.reason)). Fix eller revert den foer naeste merge; resten af koeen merges ikke." -ForegroundColor Red
  } else {
    Write-Host "  Skyldig PR: ikke entydig ($($result.reason)). Mistaenkte i merge-raekkefoelge: $suspects. Ingen automatisk revert (prod-indgreb = ejer-go)." -ForegroundColor Red
  }
}

# Review #6357 opus-fund 1: ci.yml's sti-filtrerede jobs (fx marketing-lint-build)
# koerer paa push kun for det enkelte commits egen diff. Venter vi kun paa den
# SIDSTE merge-SHA, kan en tidligere PR i raekken have roed CI uden at koeen ser
# det. Vent derfor paa ci.yml for HVER merge-SHA i raekken (push-koersler paa
# main annulleres ikke, saa det koster stort set ingen ekstra tid).
function Wait-BatchMigrations {
  foreach ($entry in @($script:trainEntries)) {
    if (-not $entry.needsMigration) { continue }
    # Opus-review #7516: et forbigaaende fejlet fil-opslag foer merge saetter
    # needsMigration fail-closed. Merge-commitets egne filer er det auto-migrate's
    # push-filter ser; viser de beviseligt ingen migration, startes workflowet
    # aldrig, og ventetid ville ende i en falsk STALL. Ukendt = vent som foer.
    if ((Test-MergeCommitMigration -Sha $entry.sha) -eq 'no') {
      Write-Host "  PR #$($entry.number): merge-commit $($entry.sha.Substring(0, [Math]::Min(8, $entry.sha.Length))) har ingen database/YYYY-*.sql - ingen Auto-migrate at vente paa." -ForegroundColor DarkGray
      continue
    }
    $ok = Wait-ForWorkflowRun -WorkflowFile 'auto-migrate.yml' -Sha $entry.sha -TimeoutMinutes $CiTimeoutMinutes -Label "Auto-migrate PR #$($entry.number)" -StallMinutes $StallMinutes
    if (-not $ok) { return $false }
  }
  return $true
}

# 'yes' | 'no' | 'unknown'. Kun et komplet, lokalt laest merge-commit kan give 'no'.
function Test-MergeCommitMigration {
  param([string]$Sha)
  if ($Sha -notmatch '^[0-9a-f]{40}$') { return 'unknown' }
  try {
    & git cat-file -e "$Sha^{commit}" 2>$null
    if ($LASTEXITCODE -ne 0) {
      # Hent kun netop dette commit, aldrig interaktivt og aldrig uden loft (en prompt eller
      # en haengende forbindelse maa ikke haenge koeen). GCM's GUI-prompt stoppes ogsaa.
      $oldPrompt = $env:GIT_TERMINAL_PROMPT
      $env:GIT_TERMINAL_PROMPT = '0'
      try {
        & git -c credential.interactive=never -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=30 fetch --quiet --no-tags origin $Sha 2>$null | Out-Null
      } finally { $env:GIT_TERMINAL_PROMPT = $oldPrompt }
      & git cat-file -e "$Sha^{commit}" 2>$null
    }
    if ($LASTEXITCODE -ne 0) { return 'unknown' }
    $paths = @(& git diff-tree --no-commit-id --name-only --no-renames -r --root $Sha 2>$null)
    if ($LASTEXITCODE -ne 0) { return 'unknown' }
  } catch { return 'unknown' }
  if (@($paths | Where-Object { $_ -cmatch '^database/[0-9]{4}-[^/]*\.sql$' }).Count -gt 0) { return 'yes' }
  return 'no'
}

function Wait-BatchCi {
  $allOk = $true
  $script:ciUnverified = $false
  foreach ($s in $script:batchShas) {
    $ok = Wait-ForWorkflowRun -WorkflowFile "ci.yml" -Sha $s -TimeoutMinutes $CiTimeoutMinutes -Label "CI (main) $($s.Substring(0, [Math]::Min(8, $s.Length)))" -StallMinutes $StallMinutes
    # #6859: en haengende CI er ikke roed - intet CI-resultat, kalderen stopper (STALL).
    if ($script:queueStall) { return $false }
    # #6859: resultat pr. SHA, saa et roedt tog kan pege den skyldige PR ud.
    if ($script:workflowRunState -in @('success', 'failure')) {
      $script:ciResults[$s] = [bool]$ok
    } else {
      # #6081: timeout/annulleret/ukendt er ingen observeret CI-fejl.
      $script:ciResults[$s] = $null
      $script:ciUnverified = $true
    }
    if (-not $ok) { $allOk = $false }
  }
  return $allOk
}

# #8505: een faelles hovedkontrol pr. tog (scripts/ci/train-check.mjs, kontakt i train-check.json).
# $null = intet svar; kalderen falder altid tilbage til dagens regel.
function Invoke-TrainCheck([string]$Command, [string[]]$Extra = @()) {
  try {
    $out = & node (Join-Path $PSScriptRoot 'ci/train-check.mjs') $Command --repo $Repo --shas ($script:batchShas -join ',') @Extra 2>$null
    if ($LASTEXITCODE -eq 0 -and $out) { return (($out | Select-Object -Last 1) | ConvertFrom-Json) }
  } catch {}
  return $null
}

# Goer kun noget, naar kontakten er 'on': afbryder de mellemliggende koersler, venter paa togets
# sidste SHA og kraever bevis for at den daekkede hele toget. Kun da skaeres $script:batchShas
# ned til den SHA. Ellers er de afbrudte koersler startet igen, og Wait-BatchCi afgoer som i dag.
# Den faelles ventetid er hoejst 60 min. (fire gange en normal koersel), fordi kontrollen pr. SHA
# bagefter har sin egen fulde frist. Den er laengere end -StallMinutes, saa haenger-alarmen gaar foerst.
function Invoke-SharedTrainCi {
  if ($DryRun -or $NoSharedCheck -or @($script:batchShas).Count -lt 2) { return }
  if (@($script:trainEntries | Where-Object { $_.needsMigration }).Count -gt 0) { return }
  $start = Invoke-TrainCheck 'prepare'
  if ($null -eq $start) { [void](Invoke-TrainCheck 'restore'); return }
  if (-not $start.shared) { return }
  $last = @($script:batchShas)[-1]
  Write-Host "  Faelles hovedkontrol for toget: venter paa $($last.Substring(0, [Math]::Min(8, $last.Length))) ($($start.cancelled) mellemliggende koersler afbrudt)." -ForegroundColor Cyan
  # En fejl i ventetiden maa ikke springe over 'verify', som starter de afbrudte koersler igen.
  try { [void](Wait-ForWorkflowRun -WorkflowFile 'ci.yml' -Sha $last -TimeoutMinutes ([Math]::Min($CiTimeoutMinutes, 60)) -Label 'CI (main) faelles for toget' -StallMinutes $StallMinutes) } catch {}
  $result = Invoke-TrainCheck 'verify'
  if ($result -and $result.green) {
    Write-Host "  [ok] Den faelles kontrol daekker hele toget (siden $($result.base.Substring(0, 8)))." -ForegroundColor Green
    $script:batchShas = @($last)
    # Blev koerslen groen lige efter haenger-alarmen, er beviset nyere end alarmen.
    $script:queueStall = $null
    return
  }
  if ($null -eq $result) { [void](Invoke-TrainCheck 'restore') }
  $why = if ($result) { $result.reason } else { 'intet svar' }
  Write-Host "  Faelles kontrol godkendte ikke toget ($why). Hver SHA kontrolleres." -ForegroundColor Yellow
}

# Skyggen: skriver den nye afgoerelse ved siden af den gaeldende. Returnerer intet, og intet laeser den.
function Write-TrainCheckShadow([bool]$CiOk) {
  if ($DryRun -or $NoSharedCheck -or $script:queueStall -or @($script:batchShas).Count -lt 2) { return }
  $current = if ($CiOk) { 'groen' } elseif ($script:ciResults.Values -contains $false) { 'roed' } else { 'ukendt' }
  $extra = @('--current', $current)
  if (@($script:trainEntries | Where-Object { $_.needsMigration }).Count -gt 0) { $extra += '--solo' }
  $result = Invoke-TrainCheck 'shadow' $extra
  if ($result -and $result.line) { Write-Host "  $($result.line)" -ForegroundColor DarkGray }
}

# Review #6357 M1: stopper koeen midt i en raekke, er de allerede mergede PR'er
# aldrig CI-verificeret. Vent paa CI (main) for alle raekkens merge-SHA'er og
# sig det tydeligt, FOER koeen afsluttes.
function Exit-Queue([int]$Code) {
  if ($script:batchMerged.Count -gt 0 -and $script:lastMergedSha) {
    $label = ($script:batchMerged | ForEach-Object { "#$_" }) -join ", "
    # Codex P1 #7104: med deploy-tog kan et aabent tog indeholde Railway/Vercel-aendringer.
    # Exit lukker det derfor med fuld CI + deploy-verifikation (Close-OpenTrain exit'er selv ved fejl).
    Write-Host "  Koeen stopper midt i et tog: $label er allerede merget. Lukker toget (CI + deploy-verifikation) foer exit." -ForegroundColor Yellow
    Close-OpenTrain
  }
  exit $Code
}

# 23/10: klar-foerst + een opdatering ad gangen (se -WaitPendingMinutes/-NoUpdateBehind).
$script:deferred = @{}
$script:trainDeploys = 0
$script:trainNeedsRailway = $false
$script:updated = @{}
$script:skipped = @()

# Kun ét forsøg per tog, også hvis GitHubs asynkrone svar er tvetydigt.
$script:frontPr = 0
$script:branchUpdateAttempted = $false
$script:branchUpdateSlot = $null
$script:branchUpdateSlotLogged = $false

function Test-RequiredCheckFailedBecauseBehind([int]$number, [string]$head) {
  # BEHIND alene fortæller intet om årsagen til et rødt check.
  $snapshot = Get-PrCheckSnapshot $number $head -RequiredOnly
  if (-not $snapshot) { return $false }
  foreach ($check in $snapshot.required) {
    if ($check.bucket -ne 'fail' -or $check.state -ne 'FAILURE' -or $check.link -notmatch '/actions/runs/\d+/job/(\d+)$') { continue }
    $jobId = $Matches[1]
    $checkRunUrl = (Invoke-GhWithRetry @('api', "repos/$Repo/actions/jobs/$jobId", '--jq', '.check_run_url') -TolerateFailure) -join ''
    if ($checkRunUrl -notmatch ("^https://api\.github\.com/repos/" + [regex]::Escape($Repo) + "/check-runs/(\d+)$")) { continue }
    $checkRunId = $Matches[1]
    $details = Invoke-GhWithRetry @('api', "repos/$Repo/check-runs/$checkRunId", '--jq', '{head_sha,name,conclusion,title:.output.title}') -TolerateFailure
    if (-not $details) { continue }
    try { $run = ($details -join '') | ConvertFrom-Json -ErrorAction Stop } catch { continue }
    if ($run.head_sha -eq $head -and $run.name -eq $check.name -and $run.conclusion -eq 'failure' -and
        $run.title -match '^Branch is (behind|out of date with) the base branch\.?$') { return $true }
  }
  return $false
}

function Test-BranchUpdateSlotOpen([scriptblock]$Now = { Get-Date }) {
  # Shared across worktrees and read under the queue lock. Legacy reservations age from the file mtime.
  if (-not $script:branchUpdateSlot) { return $false }
  if (-not (Test-Path -LiteralPath $script:branchUpdateSlot)) { return $true }
  $open = $false
  $label = 'ukendt PR'
  $expiryText = 'ukendt udløb'
  try {
    $prior = $null
    try { $prior = Get-Content -LiteralPath $script:branchUpdateSlot -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop } catch { }
    if ($prior -and $prior.PSObject.Properties['number'] -and $prior.number -gt 0) { $label = "PR #$($prior.number)" }
    $expires = $null
    if ($prior -and $prior.PSObject.Properties['expiresAt']) {
      try { $expires = [datetimeoffset]$prior.expiresAt } catch { }
    }
    if (-not $expires) {
      $expires = ([datetimeoffset](Get-Item -LiteralPath $script:branchUpdateSlot -ErrorAction Stop).LastWriteTimeUtc).AddHours(2)
    }
    $expiryText = 'udløber ' + $expires.UtcDateTime.ToString('yyyy-MM-dd HH:mm:ss') + ' UTC'
    if ([datetimeoffset](& $Now) -ge $expires) { $open = $true; return $true }
    if (-not $prior -or $prior.repo -ne $Repo -or $prior.number -le 0 -or $prior.head -notmatch '^[0-9a-f]{40}$') { return $false }
    $json = Invoke-GhWithRetry @('pr', 'view', "$($prior.number)", '--repo', $Repo, '--json', 'state,headRefOid') -TolerateFailure
    if (-not $json) { return $false }
    $pr = ($json -join '') | ConvertFrom-Json -ErrorAction Stop
    if ($pr.state -in @('CLOSED', 'MERGED')) { $open = $true; return $true }
    if ($pr.state -ne 'OPEN' -or $pr.headRefOid -notmatch '^[0-9a-f]{40}$' -or $pr.headRefOid -eq $prior.head) { return $false }
    $snapshot = Get-PrCheckSnapshot $prior.number $pr.headRefOid -RequiredOnly
    if (-not $snapshot -or -not $prior.checks) { return $false }
    $checks = @($snapshot.required)
    if (@($checks | Where-Object { $_.bucket -notin @('pass', 'fail', 'skipping', 'cancel') }).Count -gt 0) { return $false }
    foreach ($name in $prior.checks) {
      if ($name -notin @($checks | ForEach-Object { $_.name })) { return $false }
    }
    $head = (Invoke-GhWithRetry @('pr', 'view', "$($prior.number)", '--repo', $Repo, '--json', 'headRefOid', '--jq', '.headRefOid') -TolerateFailure) -join ''
    $open = ($head -eq $pr.headRefOid)
    return $open
  } catch { return $false }
  finally {
    if (-not $open -and -not $script:branchUpdateSlotLogged) {
      Write-Host "  vagt: branch-opdateringspladsen er optaget af $label ($expiryText)." -ForegroundColor Yellow
      $script:branchUpdateSlotLogged = $true
    }
  }
}

function Invoke-PrUpdateBehind([int]$number, [string]$head, [scriptblock]$Now = { Get-Date }) {
  $viewJson = Invoke-GhWithRetry @('pr', 'view', "$number", '--repo', $Repo, '--json', 'baseRefName,headRefOid,isDraft,mergeStateStatus,state') -TolerateFailure
  if (-not $viewJson) { return $false }
  try { $pr = ($viewJson -join '') | ConvertFrom-Json -ErrorAction Stop } catch { return $false }
  if ($pr.baseRefName -ne 'main' -or $pr.headRefOid -ne $head -or $pr.isDraft -ne $false -or
      $pr.mergeStateStatus -ne 'BEHIND' -or $pr.state -ne 'OPEN') { return $false }

  # Reservér før GitHub-kaldet. 202 betyder kun at GitHub har modtaget anmodningen.
  $json = Invoke-GhWithRetry @('pr', 'checks', "$number", '--repo', $Repo, '--required', '--json', 'name') -TolerateFailure
  if (-not $json) { return $false }
  try {
    $required = @(($json -join '') | ConvertFrom-Json -ErrorAction Stop | ForEach-Object { $_.name })
    if (-not $required) { return $false }
    @{ repo = $Repo; number = $number; head = $head; checks = $required; expiresAt = ([datetimeoffset](& $Now)).ToUniversalTime().AddHours(2).ToString('o') } | ConvertTo-Json -Compress |
      Set-Content -LiteralPath $script:branchUpdateSlot -Encoding utf8 -ErrorAction Stop
  } catch {
    Write-Warning "Branch-opdatering stoppet: reservationen kunne ikke gemmes."
    return $false
  }
  Write-Host "  PR #$number fejler et paakraevet check paa grund af branch-drift. Opdaterer kun denne PR." -ForegroundColor Yellow
  $response = & gh api --method PUT "repos/$Repo/pulls/$number/update-branch" -f "expected_head_sha=$head" --include 2>$null
  $status = $response | Where-Object { $_ -match '^HTTP/\S+ \d{3}\b' } | Select-Object -Last 1
  if ($status -match '^HTTP/\S+ 4\d{2}\b') {
    Remove-Item -LiteralPath $script:branchUpdateSlot -ErrorAction Stop
    Write-Warning "GitHub afviste branch-opdateringen ($status)."
    return $false
  }
  if (-not $status -or $status -notmatch '^HTTP/\S+ 202\b') {
    Write-Warning "GitHub bekraeftede ikke branch-opdateringen. Reservationen bevares, indtil tilstanden er verificeret."
    return $false
  }
  $script:updated["$number"] = $true
  return $true
}

function Wait-PrGreen([int]$number, [int]$Minutes, [scriptblock]$Now = { Get-Date }, [scriptblock]$Pause = { param($s) Start-Sleep -Seconds $s }) {
  # Poller til checks er groenne eller tiden er gaaet. Returnerer den sidste plan-entry.
  # Uret og pausen injiceres (hard rule 16, Codex P1 #7104), saa timeout kan testes.
  $deadline = (& $Now).AddMinutes($Minutes)
  $last = Get-PrPlanEntry $number
  $updatedFrom = $null
  # #9289 pkt. 11: et manglende/ugyldigt ejer-go kommer kun med ejerens nye "merge" - vent ikke.
  while ($last.checksExit -ne 0 -and -not $last.ownerGoBlocked -and (& $Now) -lt $deadline) {
    if (-not $NoUpdateBehind -and -not $script:branchUpdateAttempted -and $script:frontPr -eq $number -and
        -not $script:updated.ContainsKey("$number") -and $last.mergeState -eq 'BEHIND' -and
        $last.headSha -match '^[0-9a-f]{40}$' -and (Test-BranchUpdateSlotOpen -Now $Now) -and
        (Test-RequiredCheckFailedBecauseBehind $number $last.headSha)) {
      $script:branchUpdateAttempted = $true
      if (Invoke-PrUpdateBehind $number $last.headSha -Now $Now) { $updatedFrom = $last.headSha }
    }
    Write-Host "  venter paa PR #$number ($($last.checksSummary)), hoejst til $($deadline.ToString('HH:mm'))..." -ForegroundColor DarkGray
    & $Pause 60
    $last = Get-PrPlanEntry $number
    if ($updatedFrom -and $last.headSha -match '^[0-9a-f]{40}$' -and $last.headSha -ne $updatedFrom) {
      Invoke-GhWithRetry @('pr', 'comment', "$number", '--repo', $Repo, '--body', '@codex review') -TolerateFailure | Out-Null
      $updatedFrom = $null
    }
  }
  return $last
}

# 23/10 (Codex P1 #7104): lukker det aabne tog: CI (main) for togets SHA'er + deploy-
# verifikation hvis toget deployer. Bruges naar toget slutter normalt, foer en solo-PR
# eller en PR der ikke daekker togets deploy-maal merges, og naar koeen slutter med et
# aabent tog (fx fordi sidste kandidat blev sprunget over). Fejl = exit som foer.
function Close-OpenTrain {
  $batchLabel = ($script:batchMerged | ForEach-Object { "#$_" }) -join ", "
  $batchSize = $script:batchMerged.Count
  $sha = $script:lastMergedSha
  # #7587: togets PR'er + om det deployer, gemt foer tilstanden nulstilles nedenfor.
  $closeOutEntries = @($script:trainEntries)
  $closeOutDeploys = [bool]($script:batchBackend -or $script:batchRailway -or $script:batchVercel)
  try { Invoke-SharedTrainCi } catch {}
  $ciOk = Wait-BatchCi
  try { Write-TrainCheckShadow $ciOk } catch {}
  if (-not $ciOk) {
    if ($script:queueStall) { Stop-QueueStall }
    if ($script:ciUnverified -and -not ($script:ciResults.Values -contains $false)) {
      Write-Host "STOP: main-CI er endnu ikke verificeret groen efter $batchLabel. Kontroller koerslens status foer naeste merge." -ForegroundColor Yellow
      exit 1
    }
    Write-Host "STOP: main-CI er ROED efter $batchLabel. Fix main FOER naeste merge i koeen (rod main = stop-alt-fix-foerst)." -ForegroundColor Red
    Write-TrainCulprit 'ci'
    exit 1
  }
  if (-not (Wait-BatchMigrations)) {
    if ($script:queueStall) { Stop-QueueStall }
    Write-Host "STOP: auto-migrate er ikke verificeret for $batchLabel. Ingen naeste merge." -ForegroundColor Red
    exit 1
  }
  $script:batchMerged = @()
  $script:batchShas = @()
  $script:trainDeploys = 0
  $script:trainNeedsRailway = $false

  # Deploy-verifikation: altid naar toget udloeser et deploy (backend, Railway
  # eller Vercel/byggeinput, AGENTS regel 20). Codex P1 (#6861): et
  # deploy-paavirkende PR afslutter toget, saa "raekke paa 2+ med Railway"
  # (review #6357 B1) ville springe enkelt-PR-deploys over.
  if ($script:batchBackend -or $script:batchRailway -or $script:batchVercel) {
    $deployState = Wait-ForDeployVerification -Sha $sha -TimeoutMinutes $DeployVerifyTimeoutMinutes -StallMinutes $StallMinutes
    if ($deployState -eq 'stalled') { Stop-QueueStall }
    $gate = Get-DeployGateAction $deployState
    if ($deployState -eq 'deferred') {
      Write-Host "  AFVENTER CHECK-IN efter ${batchLabel}: jobs med lang kadence (> 30 min) er ikke bevist endnu (se deploy-verify-summary). Korte kadencer er bevist; koeen fortsaetter." -ForegroundColor Yellow
    }
    if ($gate -eq 'pending') {
      Write-Host "AFVENTER: deploy-verifikation efter $batchLabel er ikke faerdig. Ingen naeste merge; Railway er ikke meldt fejlet." -ForegroundColor Yellow
      exit 75
    }
    if ($gate -ne 'continue') {
      Write-Host "STOP: deploy-verifikation efter $batchLabel er $deployState. Ingen naeste merge uden positivt bevis." -ForegroundColor Red
      $failure = if ($deployState -eq 'failed') { Get-TrainFailedTarget } else { 'unknown' }
      Write-TrainCulprit $failure
      exit 1
    }
  } else {
    Write-Host "  $batchLabel roerer ikke backend/ - venter mindst $MinWaitMinutesNoBackend min foer naeste merge."
    Start-Sleep -Seconds ($MinWaitMinutesNoBackend * 60)
  }
  $script:batchRailway = $false
  $script:batchBackend = $false
  $script:batchVercel = $false
  $script:trainEntries = @()

  Write-Host "  [ok] $batchLabel faerdig - klar til naeste i koeen." -ForegroundColor Green
  # #7587 punkt 6: foerst nu er toget verificeret. Fail-soft (ogsaa hvis funktionen mangler).
  $patchNotesSha = $null
  try { $patchNotesSha = Invoke-TrainCloseOut -Entries $closeOutEntries -DeployVerified $closeOutDeploys }
  catch { Write-Host '  (close-out kunne ikke startes; merget er stadig verificeret.)' -ForegroundColor DarkYellow }
  # #8346: nyt patch notes-commit = datatest + deploy-verifikation foer koeen gaar videre.
  if ($patchNotesSha) { Confirm-PatchNotesCommit $patchNotesSha }
  # #7585: loesrevet auto-bevis (dry-run foerste uge) for togets PR'er efter close-out. Fail-soft, ingen ventetid, gater aldrig koeen.
  try { $proofPrs = (@($closeOutEntries | Where-Object { $null -ne $_ } | ForEach-Object { [int]$_.number }) -join ','); if ($proofPrs) { Start-Process -FilePath node -ArgumentList @((Join-Path $PSScriptRoot 'til-doers-proof.mjs'), 'run', '--pr', $proofPrs, '--dry-run', '--repo', $Repo) -WindowStyle Hidden | Out-Null } } catch {}
}

# CI-plan trin 1 (ejer 17/11): kun EEN koe ad gangen, haandhaevet i koden (ikke kun en
# hukommelses-regel). 16/11 blokerede manuelle koeer auto-toget i timevis, og to samtidige
# koeer genstarter hinandens CI. En levende markoer fra en anden proces = stop foer noget merges.
# Codex P2 (#8330): markoeren TAGES atomisk (`acquire` laeser, afviser en levende ejer og
# skriver i eet trin under en fil-laas), saa to koeer der starter samtidig ikke begge kommer
# ind. Uden bevist ejerskab merges intet (fail-closed). -DryRun tager ingen markoer.
if (-not $DryRun) {
  $acquireOut = @()
  $acquireExit = 4
  try {
    $acquireOut = @(& node $script:ActiveMarkerScript acquire --prs ($PrNumbers -join ',') --pid "$PID" 2>&1 | ForEach-Object { "$_" })
    $acquireExit = $LASTEXITCODE
  } catch { $acquireExit = 4 }
  $acquireMsg = ($acquireOut -join ' ').Trim()
  if ($acquireExit -eq 3) {
    Write-Host "STOP: en anden merge-koe koerer allerede ($acquireMsg). Vent til den er faerdig; koer aldrig to koeer samtidig." -ForegroundColor Red
    exit 3
  }
  if ($acquireExit -ne 0) {
    Write-Host "STOP: koe-markoeren kunne ikke tages ($acquireMsg). Intet merges; koer koeen igen." -ForegroundColor Red
    exit 1
  }
}
# #7587: markoeren lever fra foerste merge-forsoeg til koeen slutter; finally (nederst) fjerner den ogsaa ved STOP/exit.
try {
if (-not $DryRun) {
  $commonDir = & git -C $PSScriptRoot rev-parse --path-format=absolute --git-common-dir
  if ($LASTEXITCODE -eq 0 -and $commonDir) {
    $script:branchUpdateSlot = Join-Path $commonDir 'merge-queue-branch-update.json'
    [void](Test-BranchUpdateSlotOpen)
  }
}
for ($idx = 0; $idx -lt $plan.Count; $idx++) {
  $entry = $plan[$idx]
  $n = $entry.number
  # Batch (ejer 8/10, review #6357): naeste PR roerer heller ikke backend/ og
  # raekken er under -MaxBatch -> merge med det samme og vent paa CI (main) +
  # evt. deploy-verifikation EEN gang efter raekken.
  # Ejer 10/10 (valg B): ogsaa backend-PR'er merges i raekker paa op til
  # -MaxBatch med EEN CI- og deploy-verifikation efter raekken. Roed efter en
  # raekke = STOP, og raekken koeres igen med -NoBatch for at finde den skyldige.
  $batchWithNext = Test-MergeWithNext ([bool]$NoBatch) $idx $plan.Count ([Math]::Max($script:batchMerged.Count, $script:dryBatchSize)) $MaxBatch
  Write-Host ""
  Write-Host "=== PR #$n ===" -ForegroundColor Cyan

  # Draft-tjek FOERST - foer der ventes paa noget som helst (heller ikke
  # etape-tick-vinduet). #5220: merge-queue.ps1 opdagede foerst at PR #5216
  # var draft ved selve merge-kaldet, EFTER at koeen havde ventet paa
  # etape-tick-vinduet - 10 spildte minutter. Koeres i BEGGE tilstande
  # (ogsaa -DryRun): read-only, samme moenster som checks-tjekket herunder.
  # Ingen automatisk `gh pr ready` - det er orkestratorens valg, ikke koeens.
  $draftState = Get-PrDraftState $n
  if ($null -eq $draftState) {
    Write-Host "STOP: kunne ikke afgoere om PR #$n er draft (gh-kaldet fejlede eller gav ulaeseligt JSON) - tjek manuelt med 'gh pr view $n' foer koeen fortsaetter." -ForegroundColor Red
    Exit-Queue 1
  }
  if ($draftState) {
    Write-Host "STOP: PR #$n er draft: koer gh pr ready $n foerst." -ForegroundColor Red
    Exit-Queue 1
  }

  Wait-OutOfMergeTickWindow

  & node (Join-Path $PSScriptRoot 'wave-policy.mjs') assert-merge-allowed --pr "$n" --repo $Repo
  if ($LASTEXITCODE -ne 0) {
    # 23/10: overlap med en koerende boelge er PR-specifikt. Spring PR'en over i stedet
    # for at stoppe hele koeen (-StopOnRedPr = gammel adfaerd).
    if (-not $StopOnRedPr -and -not $DryRun) {
      Write-Host "SKIP: PR #$n overlapper en koerende boelges ownership. Springes over; koeen fortsaetter." -ForegroundColor Yellow
      $script:skipped += $n
      continue
    }
    Write-Host "STOP: Aktiv boelgemarkoer: PR #$n overlapper boelgens ownership (eller markoeren/fil-listen kunne ikke laeses) - merge-koeen er blokeret." -ForegroundColor Red
    Exit-Queue 1
  }

  $fresh = Get-PrPlanEntry $n
  # Codex P1 (#7657): hovedet skal vaere det, kalderen vurderede; ellers merges et ikke-godkendt commit.
  # Samlet tog (#8331): kun den PR springes over; resten af toget fortsaetter (-StopOnRedPr = STOP).
  $expectedHead = $ExpectHeads["$n"]
  if ($expectedHead -and $fresh.headSha -ne $expectedHead) {
    if (-not $StopOnRedPr -and -not $DryRun) {
      Write-Host "SKIP: PR #$n har hoved $($fresh.headSha) - ikke det godkendte $expectedHead. Den merges ikke; koeen fortsaetter." -ForegroundColor Yellow
      $script:skipped += $n
      continue
    }
    Write-Host "STOP: PR #$n har hoved $($fresh.headSha) - ikke det godkendte $expectedHead. Intet merges." -ForegroundColor Red
    Exit-Queue 1
  }
  # #9289 punkt 11: ejer-go mangler/er ugyldigt paa dette hoved. Der ventes ikke (det kommer
  # kun med ejerens nye "merge"); PR'en springes over, resten af koeen fortsaetter.
  if ($fresh.ownerGoBlocked) {
    Write-Host "SKIP: PR #$n merges ikke: $($fresh.checksSummary). Vis ejeren foer/efter af netop dette hoved." -ForegroundColor Yellow
    $script:skipped += $n
    continue
  }
  # #7628: konflikt KUN i TS-baseline-filerne loeses af modulet (exit 0); alt andet = uaendret adfaerd.
  # Loest = vent paa netop denne PR nu (ikke bagerst), saa naeste konflikt loeses mod den nye main.
  if ($fresh.mergeable -eq 'CONFLICTING' -and -not $script:updated.ContainsKey("$n")) {
    & node (Join-Path $PSScriptRoot 'merge-queue-baseline-resolve.mjs') --pr "$n" --repo $Repo @(if ($DryRun) { '--dry-run' }) | ForEach-Object { Write-Host "      $_" }
    if ($LASTEXITCODE -eq 0 -and -not $DryRun) { $script:updated["$n"] = $true; $script:deferred["$n"] = $true; $fresh = Get-PrPlanEntry $n }
  }
  if ($fresh.checksExit -ne 0 -and -not $StopOnRedPr -and -not $DryRun) {
    # 23/10 klar-foerst: ikke groen endnu -> bagerst i koeen een gang, saa klare PR'er
    # merges imens. Andet besoeg: vent (og opdater kun denne PR hvis den er bagud og roed).
    if (-not $script:deferred.ContainsKey("$n") -and ($idx + 1) -lt $plan.Count) {
      $script:deferred["$n"] = $true
      Write-Host "  PR #$n er ikke groen endnu ($($fresh.checksSummary)): stilles bagerst, klare PR'er foerst." -ForegroundColor DarkYellow
      $plan += $entry
      continue
    }
    # Codex P1 #7104: et aabent tog lukkes (CI + deploy) foer der ventes paa en udskudt PR,
    # saa en ny merge aldrig lander oven paa en uverificeret eller roed main.
    if ($script:batchMerged.Count -gt 0) { Close-OpenTrain }
    $script:frontPr = $n
    try { $fresh = Wait-PrGreen $n $WaitPendingMinutes }
    finally { $script:frontPr = 0 }
    if ($fresh.checksExit -ne 0) {
      Write-Host "SKIP: PR #$n er ikke groen efter $WaitPendingMinutes min ($($fresh.checksSummary)). Springes over; koeen fortsaetter." -ForegroundColor Red
      $script:skipped += $n
      continue
    }
  }
  if ($fresh.checksExit -ne 0) {
    Write-Host "STOP: PR #$n har ikke groenne paakraevede checks ($($fresh.checksSummary)). Ingen flere PR'er merges." -ForegroundColor Red
    Exit-Queue 1
  }
  # Review #6357 M3: brug den FRISKE fil-klassifikation for selve PR'en.
  $entryBackend = $entry.touchesBackend -or $fresh.touchesBackend
  $entryRailway = $entry.touchesRailway -or $fresh.touchesRailway
  $entryVercel = [bool]($entry.touchesVercel -or $fresh.touchesVercel)
  # Ejer 23/10: deploy-PR'er koerer i tog paa op til -MaxDeployBatch (foer #6861: altid alene).
  # En solo-PR (migration/motor) merges aldrig ind i et aabent tog og afslutter selv toget.
  $entryDeploys = [bool]($entryBackend -or $entryRailway -or $entryVercel)
  $entrySolo = [bool]($entry.solo -or $fresh.solo)
  # Codex P1 #7104: deploy-verify.yml udleder NEED_VERCEL/NEED_RAILWAY af den SIDSTE merge-SHA's
  # diff, og NEED_RAILWAY kraever backend-stier (cron-deploy-verification.mjs deploymentImpact),
  # ikke blot Railways watch patterns. Daekningen sammenlignes derfor med touchesBackend.
  # diff. Daekker denne PR ikke togets samlede deploy-maal, lukkes toget foerst. En solo-PR
  # (migration/motor) lukker ogsaa et aabent tog foer den merges, saa den altid koerer alene.
  # Codex P1 #7104: kravene (hvad toget skal verificere) samler plan + frisk; daekningen
  # (hvad SIDSTE merge-SHA faar verificeret) maa kun bygge paa den friske diff.
  $entryNeedsRailway = [bool]($entry.needRailway -or $fresh.needRailway)
  $coversTrain = ((-not $script:batchVercel) -or [bool]$fresh.touchesVercel) -and ((-not $script:trainNeedsRailway) -or [bool]$fresh.needRailway)
  if ($DryRun -and $script:dryBatchSize -gt 0 -and ($entrySolo -or -not $coversTrain)) {
    Write-Host "  [dry-run] ville lukke toget foer PR #$n og verificere dets deploy-maal." -ForegroundColor DarkGray
    $script:dryBatchSize = 0; $script:trainDeploys = 0; $script:trainNeedsRailway = $false
    $script:batchRailway = $false; $script:batchBackend = $false; $script:batchVercel = $false
    $batchWithNext = Test-MergeWithNext ([bool]$NoBatch) $idx $plan.Count 0 $MaxBatch
  }
  if (-not $DryRun -and $script:batchMerged.Count -gt 0 -and ($entrySolo -or -not $coversTrain)) {
    Write-Host "  PR #$n $(if ($entrySolo) { 'koerer alene (migration/motor)' } else { 'daekker ikke togets deploy-maal' }): lukker det aabne tog foerst." -ForegroundColor DarkYellow
    Close-OpenTrain
  }
  $nextSolo = (($idx + 1) -lt $plan.Count) -and [bool]$plan[$idx + 1].solo
  if ($entrySolo -or $nextSolo -or ($entryDeploys -and ($script:trainDeploys + 1) -ge $MaxDeployBatch)) { $batchWithNext = $false }
  if ($entryDeploys) { $script:trainDeploys++ }

  if ($DryRun) {
    try { Protect-StackedPullRequests -Number $n -Repo $Repo -ExpectedHead $fresh.headSha -Preview -PreviewBases $script:stackedPreviewBases }
    catch {
      Write-Host "STOP: Stablede PR'er kunne ikke kontrolleres for #$n. Ingen merge; kontroller base-relationerne." -ForegroundColor Red
      Exit-Queue 1
    }
    Write-Host "  [dry-run] ville merge nu: gh pr merge $n --squash --delete-branch --admin" -ForegroundColor DarkGray
    # #7587: forhaandsvisning af close-out efter verifikation (read-only, --dry-run).
    try { $null = Invoke-TrainCloseOut -Entries @([pscustomobject]@{ number = $n; sha = $null }) }
    catch { Write-Host '  (close-out-forhaandsvisning kunne ikke startes.)' -ForegroundColor DarkYellow }
    if ($entryRailway) { $script:batchRailway = $true }
    if ($entryBackend) { $script:batchBackend = $true }
    if ($entryVercel) { $script:batchVercel = $true }
    if ($entryNeedsRailway) { $script:trainNeedsRailway = $true }
    if ($batchWithNext) {
      $script:dryBatchSize++
      Write-Host "  [dry-run] ville merge videre uden at vente; CI (main) og evt. Deploy verify ventes EEN gang efter raekken (maks $MaxBatch)." -ForegroundColor DarkGray
    } elseif ($script:batchBackend -or $script:batchRailway -or $script:batchVercel) {
      Write-Host "  [dry-run] sidste i raekken: ville vente paa CI (main) + 'Deploy verify' for hele raekken." -ForegroundColor DarkGray
      $script:dryBatchSize = 0; $script:trainDeploys = 0; $script:trainNeedsRailway = $false; $script:batchRailway = $false; $script:batchBackend = $false; $script:batchVercel = $false
    } else {
      Write-Host "  [dry-run] ville derefter vente paa CI (main) + mindst $MinWaitMinutesNoBackend min (roerer ikke backend/)." -ForegroundColor DarkGray
      $script:dryBatchSize = 0; $script:trainDeploys = 0; $script:trainNeedsRailway = $false; $script:batchRailway = $false; $script:batchVercel = $false
    }
    continue
  }

  $failedRuns = @(Get-FailedHandedOffRuns -WaitMinutes $ReleaseChecksWaitMinutes)
  if ($script:queueStall) { Stop-QueueStall }
  if ($failedRuns.Count -gt 0) {
    Write-Host "STOP: en tidligere overdraget Deploy verify-koersel er ikke groen: $($failedRuns -join ', '). Se koerslen og PR-kommentaren foer naeste merge." -ForegroundColor Red
    Exit-Queue 1
  }
  # #7911: preserve children before the parent branch can be deleted. Final
  # tick-window/HEAD/check guards below also cover time spent retargeting.
  try { Protect-StackedPullRequests -Number $n -Repo $Repo -ExpectedHead $fresh.headSha }
  catch {
    Write-Host "STOP: Stablede PR'er kunne ikke sikres for #$n. Intet parent-merge; genlaes boernenes baser foer genforsoeg." -ForegroundColor Red
    Exit-Queue 1
  }
  # Codex P2 (#6861 runde 3): ventetiden paa release checks kan flytte merget
  # ind i etape-tick-vinduet. #4919 gaelder lige foer selve merget.
  Wait-OutOfMergeTickWindow
  # Codex P1 (#6861): ventetiderne ovenfor kan vare minutter. Er der pushet et
  # nyt commit imens, beskriver $fresh ikke laengere det hoved der merges (og
  # merget sker med --admin). Genlaes checks og hoved lige foer merget.
  $recheck = Get-PrPlanEntry $n
  # #9289 pkt. 11: blev ejer-go ugyldigt under ventetiden (samme hoved), springes kun denne PR over.
  if ($recheck.ownerGoBlocked -and $recheck.headSha -eq $fresh.headSha) {
    Write-Host "SKIP: PR #$n merges ikke: $($recheck.checksSummary). Vis ejeren foer/efter af netop dette hoved." -ForegroundColor Yellow
    $script:skipped += $n
    continue
  }
  if ($recheck.checksExit -ne 0 -or -not $recheck.headSha -or $recheck.headSha -ne $fresh.headSha) {
    Write-Host "STOP: PR #$n har aendret sig under ventetiden (hoved $($fresh.headSha) -> $($recheck.headSha), checks: $($recheck.checksSummary)). Koer koeen igen, naar det nye hoved er groent." -ForegroundColor Red
    Exit-Queue 1
  }
  # Codex P1 (#7657): sidste vagt lige foer merge - et push under Wait-PrGreen eller en
  # baseline-loesning maa aldrig merge et andet hoved end det, kalderen godkendte.
  if ($expectedHead -and $recheck.headSha -ne $expectedHead) {
    Write-Host "STOP: PR #$n har hoved $($recheck.headSha) lige foer merge - ikke det godkendte $expectedHead. Intet merges." -ForegroundColor Red
    Exit-Queue 1
  }
  Write-Host "  Merger: gh pr merge $n --squash --delete-branch --admin"
  & node (Join-Path $PSScriptRoot 'wave-policy.mjs') assert-merge-allowed --pr "$n" --repo $Repo
  if ($LASTEXITCODE -ne 0) {
    Write-Host "STOP: Boelgen har aendret sig siden preflight (overlap med PR #$n): merge er blokeret." -ForegroundColor Red
    Exit-Queue 1
  }
  # #6861 (Codex P1): merge laast til det hoved, der netop er genvalideret.
  $previousReviewDeadline = $env:CZ_MERGE_REVIEW_DEADLINE_UTC
  $guardedMergeExit = 1
  $waveEvidenceFailure = $null
  try {
    if ($CodeRabbitNight) {
      if (-not $recheck.reviewDeadlineUtc) { throw 'CodeRabbit review deadline missing' }
      $env:CZ_MERGE_REVIEW_DEADLINE_UTC = $recheck.reviewDeadlineUtc
    }
    $wavePolicyOutput = @(& node (Join-Path $PSScriptRoot 'wave-policy.mjs') guarded-merge --pr "$n" --repo $Repo --head $recheck.headSha 2>&1)
    $guardedMergeExit = $LASTEXITCODE
    $waveEvidenceFailure = Get-WaveEvidenceFailure $wavePolicyOutput
    if ($waveEvidenceFailure) { throw $waveEvidenceFailure }
    $wavePolicyOutput | ForEach-Object { Write-Host $_ }
  } catch {
    # Keep every failure on the common Exit-Queue path so already merged
    # entries still receive CI/deploy verification. Never echo native errors.
    $guardedMergeExit = 1
    if ($waveEvidenceFailure) { Write-Host $waveEvidenceFailure -ForegroundColor Red }
    else { Write-Host 'STOP: Guarded merge blev afbrudt; lukker eventuelt aabent tog foer exit.' -ForegroundColor Red }
  } finally {
    $env:CZ_MERGE_REVIEW_DEADLINE_UTC = $previousReviewDeadline
  }
  if ($guardedMergeExit -ne 0) {
    Write-Host "STOP: Merge af PR #$n fejlede eller boelgelaasen blev afvist." -ForegroundColor Red
    Exit-Queue 1
  }

  # Merge-commit-SHA'en er ikke altid straks synlig via API'et - lille retry-loop.
  $sha = $null
  for ($i = 0; $i -lt 10 -and -not $sha; $i++) {
    $viewJson = Invoke-GhWithRetry @('pr', 'view', "$n", '--repo', $Repo, '--json', 'mergeCommit') -TolerateFailure
    if ($viewJson) {
      try {
        $parsed = ($viewJson -join "") | ConvertFrom-Json
        if ($parsed.mergeCommit -and $parsed.mergeCommit.oid) { $sha = $parsed.mergeCommit.oid }
      } catch {}
    }
    if (-not $sha) { Start-Sleep -Seconds 5 }
  }
  if (-not $sha) {
    Write-Host "  [FEJL] Kunne ikke afgoere merge-commit-SHA for PR #$n - STOPPER koeen. #${n}: SHA ukendt, main-CI og deploy er IKKE verificeret for den - tjek main manuelt." -ForegroundColor Red
    # #$n er IKKE med i Exit-Queue's liste: den venter kun paa CI for den
    # sidste KENDTE merge-SHA (raekkens tidligere PR'er), som ikke indeholder #$n.
    Exit-Queue 1
  }
  Write-Host "  Merged som $sha"
  $script:batchMerged += $n
  $script:lastMergedSha = $sha
  $script:batchShas += $sha
  # #7587: merge-SHA i markoeren + SHA-kommentar STRAKS (verifikation afventer; Close-OpenTrain opdaterer den).
  Invoke-ActiveMarker @('merged', '--pr', "$n", '--sha', $sha)
  try { $null = Invoke-TrainCloseOut -Entries @([pscustomobject]@{ number = $n; sha = $sha }) -Phase 'merged' } catch {}
  $script:trainEntries += [pscustomobject]@{ number = $n; sha = $sha; needsMigration = [bool]($entry.needsMigration -or $fresh.needsMigration); touchesBackend = [bool]$entryBackend; touchesRailway = [bool]$entryRailway; touchesVercel = [bool]($entry.touchesVercel -or $fresh.touchesVercel) }
  if ($entryRailway) { $script:batchRailway = $true }
  if ($entryBackend) { $script:batchBackend = $true }
  if ($entryVercel) { $script:batchVercel = $true }
  if ($entryNeedsRailway) { $script:trainNeedsRailway = $true }

  if ($batchWithNext) {
    Write-Host "  PR #$n merget - merger videre og verificerer EEN gang efter raekken (maks $MaxBatch)." -ForegroundColor DarkGray
    continue
  }

  Close-OpenTrain
}

# 23/10: blev sidste PR i et tog sprunget over, er togets merges endnu ikke verificeret.
# Codex P1 #7104: samme lukning (CI + deploy-verifikation) som et normalt togslut.
if (-not $DryRun -and $script:batchMerged.Count -gt 0) { Close-OpenTrain }

Write-Host ""
if ($script:skipped.Count -gt 0) {
  Write-Host "SPRUNGET OVER (ikke groenne): $(($script:skipped | ForEach-Object { "#$_" }) -join ', '). Koer dem igen naar de er groenne." -ForegroundColor Yellow
}
if ($DryRun) {
  Write-Host "[dry-run] Hele koeen ($($PrNumbers.Count) PR'er) blev gennemgaaet uden fejl - alle er klar til en rigtig koersel lige nu." -ForegroundColor Green
} else {
  $finalFailed = @(Get-FailedHandedOffRuns -WaitMinutes $ReleaseChecksWaitMinutes)
  if ($script:queueStall) { Stop-QueueStall }
  if ($finalFailed.Count -gt 0) {
    Write-Host "STOP: Release checks efter sidste merge er ikke groenne: $($finalFailed -join ', '). Se koerslen foer naeste merge-koe." -ForegroundColor Red
    exit 1
  }
  if ($script:skipped.Count -gt 0) {
    Write-Host "[DELVIS] $($PrNumbers.Count - $script:skipped.Count) af $($PrNumbers.Count) PR'er er merget og verificeret." -ForegroundColor Yellow
    exit 2
  }
  Write-Host "[OK] Hele merge-koeen ($($PrNumbers.Count) PR'er) er merget og verificeret." -ForegroundColor Green
  foreach ($id in @($script:handedOffRuns)) {
    Write-Host "  Cron-bevis koerer videre i https://github.com/$Repo/actions/runs/$id (kommenterer paa PR'en naar det er faerdigt; roedt = Discord-ops-alarm, intet stop)." -ForegroundColor DarkGray
  }
}
} finally {
  # #7587: ogsaa ved STOP/exit/fejl. Fjerner kun denne process' markoer.
  Invoke-ActiveMarker @('stop')
}
