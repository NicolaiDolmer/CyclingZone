// .claude/workflows/wave.js
// ============================================================
// EEN INDGANG til parallelt byggearbejde (orkestrator-standard v2, ejer 11/9,
// #5142). Kaldes med Workflow({ name: "wave", args: { tracks: [...] } }).
//
// FEJLKLASSEN: reglerne fandtes allerede - maks 3 samtidige workers (2/9),
// TIER WAVE (6/9), fire spoergsmaal foer spawn (25/8), brief-generatoren (7/9) -
// og blev brudt igen 11/9, da orkestratoren startede 9 haandskrevne subagenter.
// CPU laa paa 100 % i timevis og ejeren maatte spoerge to gange hvad der foregik.
// Rod-aarsagen var ikke uvidenhed: reglerne laa i docs og hukommelse i stedet
// for i den handling der starter arbejdet. Dette script ER den handling.
//
// Standarden (ejer 11/9, DOLMERPC: 8 kerner, 32 GB, dedikeret til Claude Code):
//   - Lane-loft pr. maskine, eet uniformt loft hele doegnet (ikke "faerre om
//     dagen"): default 4, NICOLAIPC 6 (maalt 14/10, #6615). Kilden er
//     scripts/wave-capacity.json. Workflow-scripts kan ikke laese disk, saa
//     orkestratoren sender args.lanes (fx 6 paa NICOLAIPC); admission i
//     scripts/wave-policy.mjs afviser alt over vaertens loft.
//   - Maks 2 tunge verifikationer ad gangen paa tvaers af alle worktrees
//     (scripts/verify-lock.ps1; brief'en tvinger workers igennem den).
//   - Livstegn: draft-PR inden 30 min, push hvert 15. min, spor-vindue 120 min
//     (haardt loft 180) maalt paa BRANCH-aktivitet, recovery i SAMME worktree
//     (aldrig reset). Se punkt 1 herunder.
//   - Aabne PR'er optaelles som info af wave-policy.mjs i hooken; intet loft
//     (ejer-beslutning 22/9, variant B, #5510 - fjernet, lanerne+semaforen er bremsen).
//   - Sidste fase rydder op og fjerner .claude/run/wave-active.json.
//
// args:
//   {
//     tracks: [                       // paakraevet, 1-12 spor
//       {
//         issue: 5143,                // GitHub-issue-nummer
//         branch: "chore/5143-xyz",   // branch (worktree-slug udledes af den)
//         title: "[ops] ...",         // issue-titel (til brief + rapport)
//         scopeText: "...",           // hvad lanen skal loese
//         model: "sonnet",            // 'opus' | 'sonnet' - saettes EKSPLICIT; motor/migration/RLS/penge/sikkerhed -> opus automatisk (#6344)
//         effort: "medium",           // 'low' | 'medium' | 'high' (default medium; risiko-spor -> high), videregives til lane-agenten (#6344)
//         designGo: "8/10 #1234",     // PAAKRAEVET for spillervendt ownership (frontend/src/, frontend/public/locales/, help.json) (#6344)
//         noVisibleChange: false,     // true + noVisibleReason: "..." = undtaget design-gaten (refactor/ops uden synlig aendring)
//         tier: "TARGETED",           // 'TARGETED' | 'FULL' (maks een FULL)
//         ownership: ["scripts/x.ps1"],  // eksklusivt: ejede filer maa aendres frit
//         touches: ["frontend/src/pages/X.jsx"], // valgfrit (#5997): delte filer, kun minimal kobling (faa linjer)
//         verifyCommands: ["node --test scripts/x.test.mjs"],
//         ownNodeModules: false       // true = lanen maa selv npm-installere
//       }
//     ],
//     dryRun: false,                  // true = print planen, spawn intet
//     cleanup: "dry-run",             // kompatibilitets-metadata; oprydning er ALTID afgraenset til egen boelge (#5467)
//     allowExistingPr: false,         // true = koer spor der allerede har en aaben PR
//     expiresInMinutes: 240,          // kun metadata i planen; markoeren har ingen TTL, ejerskab + liveness afgoer (wave-policy.mjs)
//     lanes: 4,                       // antal laner; udeladt = 4. Maks = vaertens loft i scripts/wave-capacity.json (NICOLAIPC 6, ellers 4), haandhaevet af admission (#6615)
//     trackTimeoutMinutes: 120,       // foerste spor-vindue (klemmes til 10-180)
//     rollingIntake: true             // false = ingen rullende optag (#5562, se punkt 7)
//   }
//
// MODEL, EFFORT OG DESIGN-GATE (#6344, ejer 8/10; AI_CHANNEL_ROUTING.md
// §Model og effort + AGENTS.md hard rule 25). Reglerne er gates, ikke prosa:
//   - Rammer ownership/touches motor, migrationer/RLS, penge eller sikkerhed,
//     koerer sporet som opus/high uanset args; planen logger aarsagen.
//   - Et spillervendt spor uden designGo afvises (hooken i wave-policy.mjs ved
//     admission/enqueue, normalizeTrack her ved dryRun og intake). Undtaget:
//     kind:'investigate' og noVisibleChange:true med noVisibleReason.
//
// FEM VALG DER IKKE ER OPLAGTE:
//
// 1. FRYS MAALES PAA BRANCHEN, IKKE PAA TAVSHED (#5178, postmortem
//    .claude/learnings/2026-09-11-wave-timeout-er-ikke-frys.md). Indtil 13/9
//    var frys-signalet alene "ingen agent-svar inden for 60 min". Begge boelger
//    11/9 stoppede derfor paa LEVENDE spor: #4845 havde committet 12 min foer
//    stoppet, #5159 seks minutter foer. Nu er vinduet 120 min (haardt loft
//    180), og naar det loeber ud, MAALES branchen af en lille read-only
//    probe-agent foer der doemmes:
//      commit < 45 min gammel  -> sporet lever, vinduet forlaenges
//      commit >= 45 min gammel -> frys
//      branchen kan ikke maales -> frys (konservativt, se punkt 2)
//    Reglen som ren, testet kode: scripts/wave-freeze.mjs (+ .test.mjs).
//    Konstanterne herunder er en SPEJLING af den fil - workflow-scripts kan
//    ikke importere, og en test i wave-freeze.test.mjs fejler hvis de drifter.
//
// 2. FRYS STOPPER BOELGEN (jf. .claude/learnings/
//    2026-09-06-frozen-workflow-agents-hold-concurrency-slots.md). En timeout
//    AFBRYDER ikke agenten: den frosne holder stadig sin plads i workflowets
//    samtidigheds-loft. Traekker de oevrige laner nye spor ind, koerer boelgen
//    videre med usynligt reduceret kapacitet - 5-6/9 koerte bolge A reelt paa
//    2 laner fra 01:12 til 03:50 uden at det kunne ses i /workflows. Derfor:
//    ved foerste bekraeftede frys stopper boelgen, og alle spor der ikke naaede
//    at starte rapporteres som "unstarted" til relancering i en ny, ren boelge.
//    Det koster to agenters kontekst og giver fuld kapacitet igen paa minutter.
//    MODSAT: rammer et spor det haarde loft med en LEVENDE branch, er det ikke
//    et frys - sporet er bare stort. Det stoppes, boelgen koerer videre.
//
// 3. FRYS EFTERLADER ALDRIG ET DIRTY WORKTREE. Boelge 2 den 11/9 efterlod
//    ucommittet arbejde i to worktrees (5 + 2 filer), som ingen opdagede foer
//    naeste dag. Ved et frys (eller en agent der doede tavst) koeres derfor en
//    kort WAVE-FOLLOWUP-agent i SAMME worktree, der committer WIP bag guarden
//    og pusher. Den springes over i to tilfaelde: naar proben har set et rent
//    OG pushet worktree, og ved 'hard-cap'. Det sidste er vigtigt - dér lever
//    branchen, saa agenten kan stadig skrive i worktreet (en timeout afbryder
//    den ikke). To agenter der committer samme sted ville slaas om index.lock
//    og kunne commite halvskrevne filer. Sporet raabes i stedet op i loggen og
//    i rapportens `stopped`, og LANEN LUKKES: den gamle agent holder stadig
//    sin plads i samtidigheds-loftet, saa lanen maa ikke traekke et nyt spor.
//
// 4. ALLE UBEHANDLEDE SPOR RAPPORTERES. Hvert spor ender i praecis een af:
//    results (koert), skipped (ikke klar efter fase 0) eller unstarted (naaede
//    aldrig en lane). Ingen spor kan forsvinde tavst ud af koen.
//
// 5. Cleanup er altid scoped til eget waveId og registrerede lane-watch.
//    cleanup-argumentet beholdes til kompatibilitet; global proces-/worktree-
//    oprydning koeres aldrig fra boelgen (#5467).
//
// RESUME: lane-poolens raekkefoelge er IKKE deterministisk (hvilken lane der
// tager hvilket spor afhaenger af timing), saa Workflow({ resumeFromRunId })
// kan gen-spawne spor der allerede er faerdige. Derfor tjekker fase 0
// `gh pr list --head <branch>` og springer spor med en aaben PR over
// (skipped: "existing-pr"). Skal et spor med aaben PR alligevel koeres - fx et
// genoptaget spor hvis PR blev oprettet som draft foer frysningen - saettes
// args.allowExistingPr = true.
//
// BEMAERK om fase 0: Workflow-scripts har hverken filsystem- eller
// Node-API-adgang (og ingen Date.now()). Alt der skal roere disken - skrive
// wave-active.json, oprette worktrees, generere briefs, starte lane-watch -
// gaar derfor gennem en lille WAVE-SETUP-agent. Det er ikke en omvej: det er
// den eneste maade scriptet kan udfoere fase 0 paa, og det holder samtidig
// tidsstempling der hvor uret faktisk findes.
//
// 6. FIRE REGLER TILFOEJET 14-15/9 (#5220): (a) 'investigate'-spor faar et
//    fast, ikke-forlaengeligt 60-min-vindue og skal levere en af to domme
//    ("bekraeftet + fix-plan" / "afvist + bevis-test") - se
//    runInvestigateTrack + investigateBlok. (b) Maks EEN CodeRabbit CLI-runde
//    pr. spor (skrevet i briefen). (c) Koe-raekkefoelge: ERSTATTET 23/9 af
//    tungeste spor foerst (punkt 7a). Den blandede koe (lette spor forrest)
//    fik det tungeste spor til at starte sidst og koere alene i halen. (d)
//    Livstegn-prik: wave-lane-watch.ps1 sender en besked (IKKE frys) ved 15
//    min uden commit.
//
// 7. FEM REGLER TILFOEJET 23-24/9 (#5562, #5567):
//    (a) Tungeste spor foerst: sortHeavyFirst() sorterer faldende paa
//        trackWeight() = (FULL ? 2 : 0) + (opus ? 1 : 0), stabilt. Boelge A
//        23/9 havde ca. 18 % tom kapacitet i halen, fordi det tunge spor
//        startede sidst. Semaforen er uaendret: maks EET FULL-spor (kastes
//        herunder) og verify-lock.ps1 -Max 2 i hver brief/prompt.
//    (b) Rullende optag: orkestratoren koeer naeste boelges spor i den
//        KOERENDE boelge (`wave-policy.mjs enqueue`), og en ledig lane tager
//        dem via EEN delt 'WAVE-SETUP: intake'-agent (`wave-policy.mjs
//        intake`). Valget er den rene planIdleLane(); kun spor hvis status
//        opfylder releasesOwnership() frigiver deres ejerskab (--finished).
//        Spor der aldrig blev optaget, rapporteres som unstarted.
//    (c) Merge under boelge uden ownership-overlap: haandhaeves i
//        wave-policy.mjs (assert-merge-allowed + guarded-merge), ikke her.
//    (d) Reviewer paa opus, og applySchemaEvidenceRule() nedgraderer et
//        blokerende data-/skema-fund uden opslag i schema-snapshot.json,
//        en SELECT ... FROM eller fil:linje fra diffen (#5602) til
//        bemaerkning.
//    (e) Hale-tomgang: et monotont minut-ur (setTimeout, ingen Date.now())
//        maaler hver lanes spor; tailIdleLaneMinutes() giver rapportens tal.
//    Alle rene funktioner er SPEJLET i scripts/wave-freeze.mjs, og
//    wave-freeze.test.mjs sammenligner funktionskroppene.
//
// 8. BILLIGT INTAKE-TJEK (#5602, ejer 24/9: boelge R brugte ca. 0,5M tokens
//    paa fem tomme intake-agenter):
//    (a) En ledig lane starter foerst et TJEK (sonnet, effort low; #6058:
//        haiku fulgte ejerens relayede startprompt i stedet) med en minimal
//        prompt: kun `wave-policy.mjs intake --peek`, der
//        markerer faerdige branches og TAELLER koeen uden at flytte noget.
//        Kun naar koeen har spor - eller tjekket ikke gav et brugbart svar -
//        startes den fulde intake-agent (sonnet, optag + worktrees +
//        briefs). Et tjek der svarer forkert, kan altsaa forsinke et spor,
//        men aldrig tabe det.
//    (b) Voksende pauser mellem tomme tjek: intakeBackoffMinutes() giver 10,
//        20, 40 og derefter loftet 60 min. Et faerdigt spor nulstiller.
//    (c) Efter INTAKE_MAX_EMPTY_CHECKS tomme tjek i traek stopper de ledige
//        laner sig selv (planIdleLane -> 'exit'), ogsaa mens andre laner
//        koerer - paa naer den sidste ledige lane, som tjekker med
//        loft-pausen, saa laenge et spor koerer (saa et spor der koees
//        senere, stadig optages, ogsaa hvis den sidste optagne lane lukker
//        paa det haarde loft). Det logges og staar i rapportens
//        selfStoppedLanes.
//
// Refs #5142, #5178, #4918, #4919, #4920, #4924, #5220, #5562, #5567, #5602.

export const meta = {
  name: 'wave',
  description: 'Boelge: lane-loft pr. maskine (default 4, NICOLAIPC 6), verifikations-semafor 2, livstegn, reviewer pr. spor, oprydning (#5142)',
  whenToUse: 'Naar 2+ uafhaengige issues skal bygges parallelt. Eneste godkendte indgang til parallelt byggearbejde - haandskrevne Agent-spawns er blokeret af scripts/hooks/guard-agent-spawn.sh mens en boelge koerer.',
  phases: [
    { title: 'Fase 0 - opsaetning', detail: 'wave-active.json, worktrees, briefs, lane-watch' },
    { title: 'Laner', detail: 'lane-loft pr. maskine (default 4, NICOLAIPC 6), tungeste spor foerst, rullende optag, spor-vindue 120 min (loft 180), frys maalt paa branch-aktivitet' },
    { title: 'Review', detail: 'read-only reviewer pr. spor paa opus (30 min, eet gen-spawn), skema-bevisregel + ret-trin ved BLOKERENDE' },
    { title: 'Oprydning', detail: 'stop lane-watch, fjern wave-active.json, prune mergede worktrees' },
  ],
}

// ---------------------------------------------------------------- konstanter
const DEFAULT_LANES = 4
const MAX_TRACKS = 12

// SPEJLING af scripts/wave-freeze.mjs (#5178). Workflow-scripts kan ikke
// importere, saa vaerdierne staar to steder; drift-vagten
// `node --test scripts/wave-freeze.test.mjs` laeser DENNE fil og fejler hvis
// et af tallene ikke matcher modulet. Ret aldrig et tal her uden at rette det
// samme sted i modulet.
const WAVE_FREEZE = {
  TRACK_TIMEOUT_MINUTES: 120,
  TRACK_HARD_CAP_MINUTES: 180,
  TRACK_MIN_TIMEOUT_MINUTES: 10,
  BRANCH_STALL_MINUTES: 45,
  MIN_EXTENSION_MINUTES: 5,
  REVIEW_TIMEOUT_MINUTES: 30,
  REVIEW_MAX_ATTEMPTS: 2,
  PROBE_TIMEOUT_MINUTES: 5,
  STOP_TIMEOUT_MINUTES: 15,
  INVESTIGATE_TIMEOUT_MINUTES: 60,
  POKE_MINUTES: 15,
  INTAKE_POLL_MINUTES: 10,
  INTAKE_POLL_MAX_MINUTES: 60,
  INTAKE_MAX_EMPTY_CHECKS: 5,
  INTAKE_CHECK_TIMEOUT_MINUTES: 5,
  INTAKE_TIMEOUT_MINUTES: 20,
}
const FIX_TIMEOUT_MS = WAVE_FREEZE.REVIEW_TIMEOUT_MINUTES * 60 * 1000
const REPO = 'NicolaiDolmer/CyclingZone'
const MAIN_CHECKOUT = 'C:\\Dev\\CyclingZone'
const WORKTREES_ROOT = 'C:\\Dev\\CyclingZone-worktrees'
const SCRATCH_ROOT = WORKTREES_ROOT + '\\.wave-scratch'
const TIMED_OUT = Symbol('timeout')

const SETUP_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    watchPid: { type: 'string', description: 'PID paa wave-lane-watch.ps1, eller "none"' },
    activeFile: { type: 'string' },
    waveId: { type: 'string' },
    lanes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          branch: { type: 'string' },
          worktree: { type: 'string' },
          briefPath: { type: 'string' },
          ready: { type: 'boolean' },
          openPr: { type: 'string', description: 'PR-nummer paa en AABEN PR for branchen, ellers "ingen"' },
          note: { type: 'string' },
        },
        required: ['branch', 'ready'],
      },
    },
    problems: { type: 'array', items: { type: 'string' } },
  },
  required: ['ok', 'lanes'],
}

// #5562: intake-agenten svarer som fase 0 PLUS de optagne spors config,
// uaendret fra `wave-policy.mjs intake`, saa normalizeTrack kan koeres paa dem.
const TRACK_CONFIG_SCHEMA = {
  type: 'object',
  properties: {
    issue: { type: 'number' },
    branch: { type: 'string' },
    title: { type: 'string' },
    scopeText: { type: 'string' },
    model: { type: 'string' },
    // #6344: effort + design-gate-felterne skal overleve intake uaendret.
    effort: { type: 'string' },
    designGo: { type: 'string' },
    noVisibleChange: { type: 'boolean' },
    noVisibleReason: { type: 'string' },
    tier: { type: 'string' },
    kind: { type: 'string' },
    ownership: { type: 'array', items: { type: 'string' } },
    touches: { type: 'array', items: { type: 'string' } },
    verifyCommands: { type: 'array', items: { type: 'string' } },
    ownNodeModules: { type: 'boolean' },
  },
  required: ['issue', 'branch'],
}

const INTAKE_SCHEMA = {
  ...SETUP_SCHEMA,
  properties: {
    ...SETUP_SCHEMA.properties,
    tracks: { type: 'array', description: 'de optagne spor UAENDRET fra intake-kommandoens "taken"', items: TRACK_CONFIG_SCHEMA },
  },
  required: ['ok', 'lanes', 'tracks'],
}

// #5602: det billige intake-tjek svarer kun med koeens laengde.
const INTAKE_CHECK_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', description: 'false hvis kommandoen fejlede (exit-kode forskellig fra 0)' },
    pending: { type: 'number', description: 'feltet "pending" fra kommandoens JSON, 0 hvis ok=false' },
    problem: { type: 'string', description: 'fejlteksten hvis ok=false, ellers tom' },
  },
  required: ['ok', 'pending'],
}

// #7587 punkt 4: den straks-frigivelse der koeres naar et spor er bygget og
// reviewet. Kun ok + fejltekst; finishedInWave er stadig sikkerhedsnettet.
const RELEASE_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', description: 'false hvis kommandoen fejlede (exit-kode forskellig fra 0)' },
    problem: { type: 'string', description: 'fejlteksten hvis ok=false, ellers tom' },
  },
  required: ['ok'],
}

// #7587: markoer-trinnet efter et ikke-blokerende review. posted=true kun naar
// HEAD stadig var det reviewede commit og markoer-kommentaren gav exit 0.
const MARKER_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', description: 'true kun hvis begge kommandoer lykkedes' },
    posted: { type: 'boolean', description: 'true kun hvis markoeren blev skrevet (trin 2 gav exit 0)' },
    problem: { type: 'string', description: '"HEAD flyttet <sha>" eller fejlteksten, ellers tom' },
  },
  required: ['ok', 'posted'],
}

const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['GODKENDT', 'BEMAERKNINGER', 'BLOKERENDE'] },
    pr: { type: 'string', description: 'PR-nummer eller -URL, eller "ingen"' },
    // #7587: det commit dommen gaelder. Claude-markoeren skrives kun hvis PR'ens HEAD stadig er det.
    headSha: { type: 'string', description: 'PR\'ens HEAD-commit (40 tegn) fra `gh api repos/<repo>/pulls/<N> --jq .head.sha`, hentet FOER du laeste diffen' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['blokerende', 'bemaerkning'] },
          file: { type: 'string' },
          what: { type: 'string' },
          // #5567: category + evidence. applySchemaEvidenceRule() laeser dem.
          category: { type: 'string', enum: ['data-skema', 'scope', 'forbudte-filer', 'secrets', 'verifikation', 'andet'] },
          evidence: { type: 'string', description: 'hvad fundet bygger paa: fil:linje, kommando + output, schema-snapshot.json-opslag eller SELECT ... FROM' },
        },
        required: ['severity', 'what'],
      },
    },
    summary: { type: 'string' },
  },
  required: ['verdict', 'summary'],
}

// Proben er read-only og maaler branchen i worktreet. Alle felter er
// paakraevede: en probe der "glemmer" lastCommitAgeMinutes maa give et
// eksplicit ok=false, ikke et hul der laeses som en frisk branch.
const PROBE_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', description: 'false hvis git-kaldene fejlede - saa doemmes der konservativt' },
    verdict: { type: 'string', enum: ['frozen', 'extend', 'hard-cap', 'ukendt'] },
    reason: { type: 'string' },
    extendMinutes: { type: 'number' },
    lastCommitAgeMinutes: { type: 'number', description: '-1 hvis den ikke kunne maales' },
    dirty: { type: 'boolean' },
    unpushed: { type: 'number' },
    note: { type: 'string' },
  },
  required: ['ok', 'verdict', 'lastCommitAgeMinutes', 'dirty'],
}

const STOP_SCHEMA = {
  type: 'object',
  properties: {
    committed: { type: 'boolean' },
    pushed: { type: 'boolean' },
    sha: { type: 'string' },
    stillDirty: { type: 'boolean' },
    note: { type: 'string' },
  },
  required: ['committed', 'pushed'],
}

const CLEANUP_SCHEMA = {
  type: 'object',
  properties: {
    activeFileRemoved: { type: 'boolean' },
    watchStopped: { type: 'boolean' },
    prunedWorktrees: { type: 'array', items: { type: 'string' } },
    prunedBranches: { type: 'array', items: { type: 'string' } },
    notes: { type: 'array', items: { type: 'string' } },
    // #5562: fra release-outputtet (eller inspect), saa et koeet spor der
    // aldrig blev optaget, ikke forsvinder tavst.
    pendingNeverTaken: { type: 'array', items: { type: 'object', properties: { issue: { type: 'number' }, branch: { type: 'string' } }, required: ['branch'] } },
    markerTracks: { type: 'array', items: { type: 'object', properties: { issue: { type: 'number' }, branch: { type: 'string' } }, required: ['branch'] } },
  },
  required: ['activeFileRemoved'],
}

// ---------------------------------------------------------------- hjaelpere
function slugOf(branch) {
  return String(branch).replace(/[\\/]/g, '-')
}

// SPEJLING af sharedTouchPlan() i scripts/wave-policy.mjs (#5997) - hold dem
// identiske. Admission (hooken) afviser ownership-vs-touches; her vises kun de
// delte filer og merge-raekkefoelgen i planen/rapporten og i lane-briefen.
// Samme prefix-semantik som ownershipPrefix(): lukket prefix daekker sig selv
// og understi, en glob midt i et led er aaben.
function touchPrefix(raw) {
  const p = String(raw).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const head = p.split('*')[0]
  return { prefix: head.replace(/\/$/, ''), open: p.includes('*') && !head.endsWith('/') }
}
function touchCovers(x, y) {
  return x.open ? y.prefix.startsWith(x.prefix) : (y.prefix === x.prefix || y.prefix.startsWith(x.prefix + '/'))
}
function sharedTouchPlan(list) {
  const entries = []
  for (const t of list) for (const raw of (t.touches || [])) entries.push({ issue: t.issue, raw, own: touchPrefix(raw) })
  const groups = new Map()
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i]
      const b = entries[j]
      if (a.issue === b.issue || !(touchCovers(a.own, b.own) || touchCovers(b.own, a.own))) continue
      const key = (a.own.prefix.length >= b.own.prefix.length ? a : b).raw
      if (!groups.has(key)) groups.set(key, new Set())
      groups.get(key).add(a.issue)
      groups.get(key).add(b.issue)
    }
  }
  const shared = [...groups].map(([path, set]) => ({ path, issues: [...set].sort((x, y) => x - y) })).sort((x, y) => x.path.localeCompare(y.path))
  const sharing = new Set(shared.flatMap((s) => s.issues))
  const footprint = (t) => (t.ownership || []).length + (t.touches || []).length
  const mergeOrder = list.filter((t) => sharing.has(t.issue)).sort((a, b) => footprint(a) - footprint(b) || a.issue - b.issue).map((t) => t.issue)
  return { shared, mergeOrder }
}
// Hvad EET spor deler med de andre startspor (til briefen). undefined = intet.
function sharedWithFor(t) {
  const plan = sharedTouchPlan(tracks)
  const files = plan.shared.filter((s) => s.issues.includes(t.issue)).map((s) => ({ path: s.path, with: s.issues.filter((n) => n !== t.issue) }))
  return files.length > 0 ? { files, mergeOrder: plan.mergeOrder } : undefined
}

// SPEJLING af requiredModel()/designGateHits() i scripts/wave-policy.mjs
// (#6344) - hold dem identiske; drift-vagten i wave-policy.test.mjs koerer
// denne blok mod modulet. Admission (hooken) afviser allerede et spillervendt
// spor uden designGo; normalizeTrack gentager det, saa dryRun og rullende
// optag viser samme afvisning. Model-opgraderingen sker KUN her.
const TRACK_EFFORTS = ['low', 'medium', 'high']
const DEFAULT_EFFORT = 'medium'
const OPUS_RISK_PATHS = [
  ['backend/lib/engine/', 'motor'],
  ['database/', 'migration/RLS'],
  ['supabase/migrations/', 'migration/RLS'],
  ['backend/lib/billing*', 'penge/billing'],
  ['backend/lib/economy*', 'penge/oekonomi'],
]
const OPUS_SECURITY_SOURCE = '(^|[^a-z])(auth|rls|grants?|security)'
const PLAYER_FACING_PATHS = ['frontend/src/', 'frontend/public/locales/']
function gatePrefix(raw) {
  const p = String(raw).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()
  const head = p.split('*')[0]
  return { prefix: head.replace(/\/$/, ''), open: p.includes('*') && !head.endsWith('/') }
}
function gateOverlaps(a, b) {
  const x = typeof a === 'string' ? gatePrefix(a) : a
  const y = typeof b === 'string' ? gatePrefix(b) : b
  const covers = (u, v) => (u.open ? v.prefix.startsWith(u.prefix) : (v.prefix === u.prefix || v.prefix.startsWith(u.prefix + '/')))
  return covers(x, y) || covers(y, x)
}
function requiredModel(t) {
  const asked = (t && t.model) || 'sonnet'
  const effort = (t && t.effort) || DEFAULT_EFFORT
  const security = new RegExp(OPUS_SECURITY_SOURCE)
  const isProse = (p) => p.startsWith('docs/') || p.startsWith('.claude/learnings/') || p.endsWith('.md')
  const reasons = []
  const paths = [...(Array.isArray(t && t.ownership) ? t.ownership : []), ...(Array.isArray(t && t.touches) ? t.touches : [])]
  for (const raw of paths) {
    const own = gatePrefix(raw)
    for (const [risk, why] of OPUS_RISK_PATHS) if (gateOverlaps(own, risk)) reasons.push(`${why} (${raw})`)
    if (!isProse(own.prefix) && security.test(own.prefix)) reasons.push(`sikkerhed (${raw})`)
  }
  const unique = [...new Set(reasons)]
  if (!unique.length) return { model: asked, effort, upgraded: false, reasons: [] }
  return { model: 'opus', effort: 'high', upgraded: asked !== 'opus' || effort !== 'high', reasons: unique }
}
function designGateHits(t) {
  if (t && t.kind === 'investigate') return []
  if (t && typeof t.designGo === 'string' && t.designGo.trim()) return []
  if (t && t.noVisibleChange === true && typeof t.noVisibleReason === 'string' && t.noVisibleReason.trim()) return []
  const own = Array.isArray(t && t.ownership) ? t.ownership : []
  return own.filter((raw) => {
    const p = gatePrefix(raw)
    return p.prefix.endsWith('help.json') || PLAYER_FACING_PATHS.some((f) => gateOverlaps(p, f))
  })
}
// Slut paa #6344-spejlingen.

// #6335: declaration-only mirror of broadSharedDirectory. No filesystem access
// in Workflow; admission supplies branch-diff suggestions in wave-policy.mjs.
const BROAD_SHARED_DIRECTORIES = [
  'backend/lib', 'backend/routes', 'frontend/src/pages',
  'frontend/src/components', 'frontend/src/hooks', 'frontend/src/lib', 'frontend/src/utils',
]
function broadSharedDirectory(raw) {
  const p = raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const head = p.split('*')[0]
  const own = { prefix: head.replace(/\/$/, ''), open: p.includes('*') && !head.endsWith('/') }
  return BROAD_SHARED_DIRECTORIES.find(prefix => own.open ? prefix.startsWith(own.prefix) : (prefix === own.prefix || prefix.startsWith(own.prefix + '/')))
}
function assertNarrowDeclarations(raw) {
  for (const field of ['ownership', 'touches']) {
    for (const entry of (Array.isArray(raw[field]) ? raw[field] : [])) {
      if (broadSharedDirectory(entry)) throw new Error(`${field} too broad for #${raw.issue}: ${entry}. Declare concrete files or a small subdirectory; wave-policy admission reports branch-diff suggestions.`)
    }
  }
}
// End #6335 declaration mirror.

function normalizeTrack(raw, index) {
  if (!raw || typeof raw !== 'object') throw new Error(`wave: spor ${index} er ikke et objekt`)
  const issue = raw.issue
  const branch = raw.branch
  if (!issue) throw new Error(`wave: spor ${index} mangler "issue"`)
  if (!branch) throw new Error(`wave: spor ${index} (#${issue}) mangler "branch"`)
  assertNarrowDeclarations(raw)
  const askedModel = raw.model || 'sonnet'
  if (askedModel !== 'opus' && askedModel !== 'sonnet') {
    throw new Error(`wave: spor #${issue} har ugyldig model "${askedModel}" (brug 'opus' eller 'sonnet')`)
  }
  if (raw.effort !== undefined && !TRACK_EFFORTS.includes(raw.effort)) {
    throw new Error(`wave: spor #${issue} har ugyldig effort "${raw.effort}" (brug ${TRACK_EFFORTS.join(', ')})`)
  }
  // #6344: design-gaten (AGENTS.md hard rule 25). Samme regel som admission.
  const gateHits = designGateHits(raw)
  if (gateHits.length > 0) {
    throw new Error(`wave: spillervendt spor #${issue} (${gateHits.join(', ')}) mangler designGo (AGENTS.md hard rule 25). Faa ejerens go paa problem + loesning foerst og send designGo: "<dato/link>" - eller kind:'investigate', eller noVisibleChange:true med noVisibleReason.`)
  }
  // #6344: risiko styrer modellen - motor/migrationer/RLS/penge/sikkerhed = opus/high.
  const routed = requiredModel(raw)
  const model = routed.model
  const slug = slugOf(branch)
  return {
    issue,
    branch,
    slug,
    title: raw.title || `issue #${issue}`,
    scopeText: raw.scopeText || '',
    model,
    effort: routed.effort,
    askedModel,
    modelUpgrade: routed.upgraded ? routed.reasons : [],
    designGo: typeof raw.designGo === 'string' ? raw.designGo : '',
    noVisibleChange: raw.noVisibleChange === true,
    noVisibleReason: typeof raw.noVisibleReason === 'string' ? raw.noVisibleReason : '',
    // #5220: 'investigate' er et undersoegelsesspor - intet build, fast
    // 60-min-vindue, ingen review/fix-trin (se runInvestigateTrack).
    kind: raw.kind === 'investigate' ? 'investigate' : 'build',
    tier: raw.tier === 'FULL' ? 'FULL' : 'TARGETED',
    ownership: Array.isArray(raw.ownership) ? raw.ownership : [],
    // #5997: delte filer (valgfri). Admission i wave-policy.mjs validerer dem.
    touches: Array.isArray(raw.touches) ? raw.touches : [],
    verifyCommands: Array.isArray(raw.verifyCommands) ? raw.verifyCommands : [],
    ownNodeModules: raw.ownNodeModules === true,
    worktree: `${WORKTREES_ROOT}\\${slug}`,
    scratch: `${SCRATCH_ROOT}\\${slug}`,
    briefPath: `${SCRATCH_ROOT}\\${slug}\\brief-${slug}.md`,
    configPath: `${SCRATCH_ROOT}\\${slug}\\brief-${slug}.json`,
  }
}

// #6344: planlinjen viser model/effort, og en automatisk opus-opgradering
// logges med aarsag, saa ejeren kan se HVORFOR et spor koerer dyrere.
function planLinesFor(t, i) {
  const lines = [`  ${i + 1}. #${t.issue} ${t.branch} [${t.model}/${t.effort}/${t.tier}] -> ${t.worktree}`]
  if (t.modelUpgrade && t.modelUpgrade.length > 0) {
    lines.push(`     model-opgradering #${t.issue}: ${t.askedModel} -> opus/high (${t.modelUpgrade.join('; ')})`)
  }
  if (t.designGo) lines.push(`     design-go #${t.issue}: ${t.designGo}`)
  else if (t.noVisibleChange) lines.push(`     ingen synlig aendring #${t.issue}: ${t.noVisibleReason}`)
  return lines
}

// SPEJLING af classifyStall() i scripts/wave-freeze.mjs - hold dem identiske.
// Bruges kun som fallback naar probe-agenten leverede raa tal men ikke selv
// naaede at koere `node scripts/wave-freeze.mjs`.
function classifyStall(p) {
  const stall = WAVE_FREEZE.BRANCH_STALL_MINUTES
  const hardCap = WAVE_FREEZE.TRACK_HARD_CAP_MINUTES
  const elapsed = Number((p && p.elapsedMinutes) || 0)
  const age = p && p.lastCommitAgeMinutes
  const ageOk = age !== null && age !== undefined && age !== '' && Number.isFinite(Number(age)) && Number(age) >= 0
  if (!p || p.probeOk !== true || !ageOk) {
    return { verdict: 'frozen', reason: 'probe-failed', extendMinutes: 0, stopsWave: true }
  }
  const ageMin = Number(age)
  if (ageMin >= stall) {
    return { verdict: 'frozen', reason: 'branch-stall', extendMinutes: 0, stopsWave: true }
  }
  const remaining = hardCap - elapsed
  if (remaining <= 0) {
    return { verdict: 'hard-cap', reason: 'hard-cap-reached', extendMinutes: 0, stopsWave: false }
  }
  const wanted = Math.max(stall - ageMin, WAVE_FREEZE.MIN_EXTENSION_MINUTES)
  return {
    verdict: 'extend',
    reason: 'branch-active',
    extendMinutes: Math.round(Math.min(wanted, remaining) * 10) / 10,
    stopsWave: false,
  }
}

// SPEJLING af planReviewAttempt() i scripts/wave-freeze.mjs.
function planReviewAttempt(attempt) {
  const n = Math.max(1, Math.round(Number(attempt) || 1))
  return {
    attempt: n,
    timeoutMinutes: WAVE_FREEZE.REVIEW_TIMEOUT_MINUTES,
    respawn: n < WAVE_FREEZE.REVIEW_MAX_ATTEMPTS,
    final: n >= WAVE_FREEZE.REVIEW_MAX_ATTEMPTS,
  }
}

// SPEJLING of classifyBuildRecoveryFailure in scripts/wave-freeze.mjs.
function classifyBuildRecoveryFailure(outcome) {
  if (!outcome || outcome.settled !== true) return null
  const rejected = outcome.error !== null && outcome.error !== undefined
  const value = rejected ? outcome.error : outcome.value
  const text = String((value && value.message) || value || '').trim()
  const api = text.match(/^API Error:\s*(5\d{2})(?:\s|:|$)/i)
  if (api && (rejected || !/[\r\n]/.test(text))) return { reason: `api-${api[1]}`, terminalEvidence: 'agent-settled' }
  if (outcome.terminalConfirmed === true && /^API (?:Error|Response Error):\s*(?:response|request)\s+(?:timed out|timeout)\b/i.test(text)) {
    return { reason: 'response-timeout', terminalEvidence: 'explicit-terminal' }
  }
  return null
}

// SPEJLING af needsGracefulStop() i scripts/wave-freeze.mjs.
// 'hard-cap' undtages: dér lever branchen, saa lane-agenten arbejder stadig i
// worktreet (en timeout afbryder ikke agenten). To agenter der committer samme
// sted giver index.lock-kamp og halvskrevne WIP-commits.
function needsGracefulStop(p) {
  if (!p) return true
  if (p.verdict === 'hard-cap') return false
  if (p.probeOk !== true) return true
  if (p.dirty === true) return true
  // Et umaaleligt tal (-1, NaN, mangler) er IKKE "nul upushede" - en branch
  // uden upstream har hele sit arbejde liggende lokalt.
  const raw = p.unpushed
  if (raw === null || raw === undefined || raw === '') return true
  const unpushed = Number(raw)
  return !Number.isFinite(unpushed) || unpushed !== 0
}

// SPEJLING af resolveTrackTimeoutMinutes() i scripts/wave-freeze.mjs.
function resolveTrackTimeoutMinutes(requested) {
  const n = Number(requested)
  if (!Number.isFinite(n) || n <= 0) return WAVE_FREEZE.TRACK_TIMEOUT_MINUTES
  return Math.min(
    WAVE_FREEZE.TRACK_HARD_CAP_MINUTES,
    Math.max(WAVE_FREEZE.TRACK_MIN_TIMEOUT_MINUTES, Math.round(n)),
  )
}

// SPEJLING af trackWeight()/sortHeavyFirst() i scripts/wave-freeze.mjs - hold
// dem identiske (#5562, erstatter #5220's blandede koe). Tungeste spor foerst:
// (FULL ? 2 : 0) + (opus ? 1 : 0), faldende og stabilt, saa orkestratorens
// raekkefoelge er tie-breaker. Maks EET FULL-spor og semaforen (maks 2 tunge
// koersler) haandhaeves uafhaengigt af koeen, saa to FULL kan ikke starte.
function trackWeight(t) {
  if (!t) return 0
  return (t.tier === 'FULL' ? 2 : 0) + (t.model === 'opus' ? 1 : 0)
}
function sortHeavyFirst(list) {
  return (Array.isArray(list) ? list : [])
    .map((t, i) => ({ t, i, w: trackWeight(t) }))
    .sort((a, b) => b.w - a.w || a.i - b.i)
    .map((x) => x.t)
}

// SPEJLING af planIdleLane() i scripts/wave-freeze.mjs (#5562, rullende
// optag): 'take' | 'intake' | 'wait' | 'exit' for en lane uden spor.
// #5602: efter INTAKE_MAX_EMPTY_CHECKS tomme tjek i traek stopper lanen sig
// selv - medmindre den er den sidste ledige lane (idleLanes).
function planIdleLane(state) {
  const s = state || {}
  if (s.stoppedByFreeze) return 'exit'
  if (Number(s.queued) > 0) return 'take'
  if (s.intakeEnabled === false) return 'exit'
  if (!s.intakeEmpty) return 'intake'
  if (Number(s.emptyStreak) >= WAVE_FREEZE.INTAKE_MAX_EMPTY_CHECKS && Number(s.idleLanes) > 1) return 'exit'
  if (Number(s.activeLanes) > 0) return 'wait'
  return 'exit'
}

// SPEJLING af intakeBackoffMinutes() i scripts/wave-freeze.mjs (#5602):
// pausen efter det n'te tomme intake-tjek i traek (10, 20, 40, loft 60).
function intakeBackoffMinutes(emptyStreak) {
  const n = Math.max(1, Math.round(Number(emptyStreak) || 1))
  const minutes = WAVE_FREEZE.INTAKE_POLL_MINUTES * Math.pow(2, Math.min(n - 1, 10))
  return Math.min(WAVE_FREEZE.INTAKE_POLL_MAX_MINUTES, minutes)
}

// SPEJLING af releasesOwnership() i scripts/wave-freeze.mjs (#5562). Kun en
// beviseligt faerdig lane-agent frigiver ejerskab; en timeout afbryder ikke.
function releasesOwnership(status) {
  return status === 'bygget' || status === 'rettet' || status === 'undersoegt' || status === 'undersoegt-ufuldstaendig'
}

// SPEJLING af applySchemaEvidenceRule() i scripts/wave-freeze.mjs (#5567).
// Et blokerende data-/skema-fund uden opslag nedgraderes til bemaerkning.
// #5602: fil:linje i evidence taeller som bevis; kun prod-paastande rammes.
function applySchemaEvidenceRule(review) {
  if (!review || typeof review !== 'object' || !Array.isArray(review.findings)) {
    return { review, downgraded: [] }
  }
  const schemaWords = /\bkolonne|\bcolumn|\bnot\s+null\b|\bconstraint|\bmigration|\brls\b|\bforeign\s+key|\benums?\b/i
  const fileLine = /[\w./\\-]+\.[a-z0-9]+:\d+/i
  const hasEvidence = (text) => /schema-snapshot\.json/i.test(text) || /\bselect\b[\s\S]*?\bfrom\b/i.test(text) || fileLine.test(text)
  const downgraded = []
  const findings = review.findings.map((f) => {
    if (!f || f.severity !== 'blokerende') return f
    const isData = f.category === 'data-skema' || (!f.category && schemaWords.test(String(f.what || '')))
    if (!isData || hasEvidence(String(f.evidence || ''))) return f
    const next = { ...f, severity: 'bemaerkning', note: 'nedgraderet: mangler fil:linje, skema- eller prod-opslag (#5567, #5602)' }
    downgraded.push(next)
    return next
  })
  if (downgraded.length === 0) return { review, downgraded }
  const stillBlocking = findings.some((f) => f && f.severity === 'blokerende')
  const verdict = review.verdict === 'BLOKERENDE' && !stillBlocking ? 'BEMAERKNINGER' : review.verdict
  return { review: { ...review, findings, verdict }, downgraded }
}

// SPEJLING af planClaudeMarker() i scripts/wave-freeze.mjs (#7587). Den
// endelige dom -> Claude-review-markoer (clean/notes); BLOKERENDE eller
// manglende PR/HEAD-SHA giver ingen markoer. body binder markoeren til det
// reviewede commit (sha=). Note og body bygges kun af kode.
function planClaudeMarker(review) {
  const r = review && typeof review === 'object' ? review : {}
  const verdict = r.verdict === 'GODKENDT' ? 'clean' : r.verdict === 'BEMAERKNINGER' ? 'notes' : null
  if (!verdict) return { post: false, reason: r.verdict === 'BLOKERENDE' ? 'blokerende' : 'ukendt-dom' }
  const findings = Array.isArray(r.findings) ? r.findings : []
  if (findings.some((f) => f && f.severity === 'blokerende')) return { post: false, reason: 'blokerende-fund' }
  const prMatch = String(r.pr || '').trim().match(/^#?(\d+)$|\/pull\/(\d+)(?:[/?#]|$)/)
  const pr = prMatch ? Number(prMatch[1] || prMatch[2]) : 0
  if (!(pr > 0)) return { post: false, reason: 'ingen-pr' }
  const headSha = String(r.headSha || '').trim().toLowerCase()
  if (!/^[0-9a-f]{40}$/.test(headSha)) return { post: false, reason: 'ingen-head-sha' }
  const notes = findings.filter((f) => f && f.severity === 'bemaerkning').length
  const label = verdict === 'clean' ? 'GODKENDT' : `BEMAERKNINGER (${notes})`
  const note = `Boelge-reviewer: ${label}, commit ${headSha.slice(0, 7)}.`
  const body = `<!-- claude-review: ${verdict} sha=${headSha} --> **Claude-review:** ${note}`
  return { post: true, verdict, pr, headSha, note, body }
}

// SPEJLING af tailIdleLaneMinutes() i scripts/wave-freeze.mjs (#5562).
function tailIdleLaneMinutes(input) {
  const p = input || {}
  const lanes = Math.max(0, Math.round(Number(p.lanes) || 0))
  const end = Math.max(0, Number(p.endMinute) || 0)
  const list = (Array.isArray(p.intervals) ? p.intervals : []).filter((x) => x && Number.isFinite(Number(x.start)))
  if (lanes === 0 || end === 0 || list.length === 0) {
    return { tailStartMinute: end, idleLaneMinutes: 0, capacityPct: 0 }
  }
  const tailStart = Math.min(end, Math.max(...list.map((x) => Number(x.start))))
  let busy = 0
  for (const x of list) {
    const open = x.closed === true || x.end === null || x.end === undefined || !Number.isFinite(Number(x.end))
    const stop = open ? end : Math.min(end, Number(x.end))
    busy += Math.max(0, stop - Math.max(tailStart, Number(x.start)))
  }
  const idle = Math.max(0, lanes * (end - tailStart) - busy)
  return {
    tailStartMinute: tailStart,
    idleLaneMinutes: idle,
    capacityPct: Math.round((idle / (lanes * end)) * 1000) / 10,
  }
}

// SPEJLING af extractInvestigateVerdict() i scripts/wave-freeze.mjs - hold
// identiske (#5220, CodeRabbit-fund: enhver rapport blev foer accepteret
// ubetinget som en gyldig undersoegelse - selv "ved ikke"). Returnerer
// 'bekraeftet'|'afvist'|null (null = ufuldstaendig aflevering, ALDRIG en
// gaettet dom - hverken ingen af de to fraser eller begge paa een gang).
function extractInvestigateVerdict(reportText) {
  const text = String(reportText || '')
  const hasConfirmed = /bekraeftet\s*\+\s*fix-plan/i.test(text)
  const hasRejected = /afvist\s*\+\s*bevis-test/i.test(text)
  if (hasConfirmed && !hasRejected) return 'bekraeftet'
  if (hasRejected && !hasConfirmed) return 'afvist'
  return null
}

// SPEJLING af findDeliveredPr() i scripts/wave-freeze.mjs (#8233). Sporets PR
// fra reviewerens pr-felt eller fra en 'PR: <url>'-linje i lanens slutrapport
// (andre PR-links i rapporten er kilder, ikke levering); ellers null.
function findDeliveredPr(row) {
  if (!row || typeof row !== 'object') return null
  const pr = String(row.pr || '').trim()
  if (/pull\/\d+|#\d+|^\d+$/.test(pr)) return pr
  const m = String(row.report || '').match(/^[\s>*-]*PR(?:-URL)?\**\s*:\**\s*<?(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)/im)
  return m ? m[1] : null
}

// SPEJLING af isNotDelivered() i scripts/wave-freeze.mjs (#8233). Et spor der
// sluttede uden PR er 'not-delivered'; stoppede spor staar allerede i stopped.
function isNotDelivered(row) {
  const finished = ['bygget', 'rettet', 'rettelse-mangler', 'undersoegt', 'undersoegt-ufuldstaendig']
  if (!row || !finished.includes(row.status)) return false
  return findDeliveredPr(row) === null
}

// Per-spor-timeout. VIGTIGT (natboelgen 5-6/9): en timeout frigiver IKKE lanen
// hos den frosne agent - den frosne holder sin plads i samtidigheds-loftet.
// Timeouten er en oevre graense paa hvor laenge lane-poolen VENTER paa et spor,
// ikke en garanti for at ressourcen er tilbage. Derfor MAALES branchen (#5178)
// foer et udloebet vindue doemmes som frys.
function withTimeout(promise, ms, label) {
  let timer = null
  return Promise.race([
    promise,
    new Promise((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), ms) }),
  ]).then((r) => {
    if (r === TIMED_OUT) log(`TIMEOUT efter ${Math.round(ms / 60000)} min: ${label}`)
    return r
  }).finally(() => {
    // Ryd timeren ogsaa naar lanen blev faerdig foerst (og ogsaa hvis den
    // afviste): ellers holder en to-timers timer scriptet i live efter at
    // alt arbejde er slut.
    if (timer !== null) clearTimeout(timer)
  })
}

// #5220: tvungen aflevering for undersoegelsesspor - staar ORDRET her, saa den
// ikke kan mangle hverken i den fil-genererede brief (scripts/make-wave-brief.mjs)
// eller i dette scripts inline-fallback, hvis brief-filen ikke kunne laeses.
function investigateBlok(track) {
  return [
    `Dette er et UNDERSOEGELSESSPOR (kind: investigate, #5220), ikke et byggespor:`,
    `fast vindue paa ${WAVE_FREEZE.INVESTIGATE_TIMEOUT_MINUTES} min - IKKE forlaengeligt, ingen frys-probe (der er maaske slet ingen commits at maale paa).`,
    'Din slutrapport SKAL ende med PRAECIS EEN af disse to domme, ordret:',
    '- "bekraeftet + fix-plan": problemet er reproduceret/bekraeftet, med en konkret plan for rettelsen (trin, filer, risiko).',
    '- "afvist + bevis-test": problemet kunne IKKE bekraeftes, med beviset vedlagt - en test, et logudsnit, eller en konkret reproduktion du proevede og som IKKE fejlede.',
    'Lever ALDRIG et tredje svar ("ved ikke", "maaske") - vaelg den dom bevisernevet peger paa.',
  ].join('\n')
}

// #8233: et undersoegelsesspors rapport maa aldrig kun ende i scratch (to
// gange 16/11 gik et resultat naesten tabt). Rapporten committes som fil paa
// sporets egen branch og leveres i en draft-PR; scripts/make-wave-brief.mjs
// skriver samme krav ind i den fil-genererede brief.
function investigateLeveranceLines(track) {
  const reportFile = `docs/audits/undersoegelse-${track.slug}.md`
  const msgFile = `${track.scratch}\\msg-${track.slug}.txt`
  return [
    'Leverance (#8233, bindende): rapporten SKAL ende i en draft-PR, aldrig kun i scratch.',
    `1. Skriv rapporten med Write-vaerktoejet til ${track.worktree}\\${reportFile.replace(/\//g, '\\')} (offentligt repo: ingen praecise balance-tal, holdnavne, brugernavne, id'er eller e-mails).`,
    `2. Commit-beskeden skrives til ${msgFile} (aldrig heredoc), med "Refs #${track.issue}".`,
    `3. \`git -C "${track.worktree}" add ${reportFile}\` (kun den fil), og commit KUN bag guarden: \`bash "${track.worktree}/scripts/guard-commit-branch.sh" ${track.branch} "${track.worktree}" && git -C "${track.worktree}" commit -F "${msgFile}"\`. Blokerer guarden: STOP og rapporter det.`,
    `4. \`git -C "${track.worktree}" push -u origin ${track.branch}\`.`,
    `5. \`gh pr create --draft --base main --head ${track.branch} --title "docs(audit): undersoegelse af #${track.issue}" --body "Refs #${track.issue} - undersoegelsesspor (kind: investigate). Dom og bevis i ${reportFile}." --label docs-only\`. Ikke Closes, aldrig \`gh pr ready\`, aldrig merge.`,
  ]
}

function laneBrief(track) {
  // Briefen ligger som fil (genereret af scripts/make-wave-brief.mjs), saa de
  // bindende blokke kommer fra EEN kilde og ikke kan drifte fra dette script.
  // De faa gates der ALDRIG maa mangle staar alligevel her, saa en lane ikke
  // staar helt uden regler hvis fil-laesningen fejler.
  //
  // CodeRabbit (#5220): et investigate-spor bygger ingen kode - build-gates som
  // livstegn, TIER-verifikation og CodeRabbit-CLI er meningsloese her. Egen,
  // trimmet gren i stedet for at genbruge byggeteksten. #8233: rapporten
  // committes dog og leveres i en draft-PR (investigateLeveranceLines).
  if (track.kind === 'investigate') {
    return [
      `WAVE-LANE: #${track.issue} ${track.branch} (undersoegelsesspor, kind: investigate, #5220)`,
      '',
      ...subStepScopeLines(`undersoeg #${track.issue} efter din brief og afgiv dommen`, 'worker'),
      '',
      'Du er en autonom boelge-worker uden kontekst fra mor-samtalen.',
      '',
      `FOERSTE HANDLING: laes HELE din brief: ${track.briefPath}`,
      'Den er din fulde kontrakt. Foelg den ordret. Kan du ikke laese den, saa STOP og rapporter det - gaet ikke.',
      '',
      'Dette spor bygger INTET (ingen kode-aendring), men leverer sin rapport i en draft-PR (#8233). Gates der gaelder uanset hvad:',
      `- Arbejdsmappe: ${track.worktree}. Aendr ingen kode; den eneste fil du skriver der, er rapporten.`,
      '- INGEN baggrundsjob, alt i FORGRUNDEN, ingen under-agenter.',
      `- Fast vindue paa ${WAVE_FREEZE.INVESTIGATE_TIMEOUT_MINUTES} min - IKKE forlaengeligt. Lever PR'en i god tid inden vinduet lukker.`,
      '',
      `Issue: #${track.issue} - ${track.title}`,
      track.scopeText ? `Scope: ${track.scopeText}` : '',
      '',
      investigateBlok(track),
      '',
      ...investigateLeveranceLines(track),
      '',
      `Slutrapport (kort, dansk): hvad du undersoegte og hvordan, og din egen rapport-PR paa sin egen linje ("PR: https://github.com/.../pull/N" - kun den linje taeller som levering, andre PR-links er kilder). Uden den linje melder boelgen sporet 'not-delivered'. Din SIDSTE saetning SKAL vaere PRAECIS en af de to domme ovenfor.`,
    ].filter(Boolean).join('\n')
  }

  return [
    `WAVE-LANE: #${track.issue} ${track.branch}`,
    '',
    ...subStepScopeLines(`byg #${track.issue} paa ${track.branch} efter din brief`, 'worker'),
    '',
    'Du er en autonom boelge-worker uden kontekst fra mor-samtalen.',
    '',
    `FOERSTE HANDLING: laes HELE din brief: ${track.briefPath}`,
    'Den er din fulde kontrakt. Foelg den ordret. Kan du ikke laese den, saa STOP og rapporter det - gaet ikke.',
    '',
    'Gates der gaelder uanset hvad (gentaget her med vilje):',
    `- ABSOLUT WORKING DIR: ${track.worktree} - brug \`git -C "${track.worktree}"\` til ALLE git-kald. Arbejd ALDRIG i ${MAIN_CHECKOUT}.`,
    `- Commit KUN bag guarden: \`bash "${track.worktree}/scripts/guard-commit-branch.sh" ${track.branch} "${track.worktree}"\`.`,
    `- Commit-besked-fil: ${track.scratch}\\msg-${track.slug}.txt (uden for worktreet). Aldrig heredoc.`,
    `- Tunge kommandoer wrappes: \`pwsh -File "${track.worktree}\\scripts\\verify-lock.ps1" -Max 2 -Timeout 1800 -- <kommando>\`.`,
    '- Draft-PR inden 30 min, push mindst hvert 15. minut, alt i FORGRUNDEN, ingen baggrundsjob, ingen under-agenter.',
    '- CodeRabbit CLI er VALGFRI (#6654): kun hvis `coderabbit` er installeret, maks EEN runde (`coderabbit review --base main --committed`) foer `gh pr ready` (#5220). Mangler den, blokerer det aldrig `gh pr ready`.',
    `- Refs #${track.issue} i PR-body (ikke Closes).`,
    '',
    `Issue: #${track.issue} - ${track.title}`,
    track.scopeText ? `Scope: ${track.scopeText}` : '',
    ...(track.touches && track.touches.length > 0 ? [
      '',
      `Ejede filer (ownership) maa du aendre frit. Delte filer (touches: ${track.touches.join(', ')}) kun med minimal kobling (faa linjer) - andre spor roerer dem ogsaa (#5997).`,
    ] : []),
    '',
    'Slutrapport (kort, dansk): branch, PR-URL, commit-SHA, hovedaendringer, verifikations-status, hvad verifikationen IKKE daekker.',
  ].filter(Boolean).join('\n')
}

// Frys-probe (#5178). Read-only, sonnet, kort levetid: den maaler BRANCHEN, saa
// et udloebet vindue ikke doemmes paa agentens tavshed alene. Regnestykket
// ligger i scripts/wave-freeze.mjs, og proben kalder den CLI - saa dommen
// kommer fra den testede kilde og ikke fra en agents hovedregning.
function recoveryBrief(track, reason) {
  return [
    `WAVE-LANE: #${track.issue} ${track.branch} (recovery 1/1)`,
    '',
    ...subStepScopeLines(`genoptag #${track.issue} i samme worktree`, 'worker'),
    '',
    `Den tidligere agent er observeret terminal (${reason}). Dette er eneste automatiske genoptagelse.`,
    `SAMME worktree: ${track.worktree}; SAMME branch: ${track.branch}.`,
    'FOER arbejdet: maal branch, git status, lokale/upushede commits og eksisterende draft-PR.',
    'Bevar eksisterende arbejde. Ingen reset, stash, ny branch, nyt worktree eller dublet-PR.',
    'Fortsaet fra maalt WIP-status; gentag ikke afsluttede handlinger blindt.',
    'Hvis en anden writer stadig koerer, STOP uden at skrive.',
    'Orkestratoren koerer det normale uafhaengige review efter aflevering.',
    '',
    laneBrief(track),
  ].join('\n')
}

function probePrompt(track, elapsedMinutes) {
  return [
    `READ-ONLY: frys-probe paa #${track.issue} ${track.branch} (#5178)`,
    '',
    ...subStepScopeLines(`maal om ${track.branch} lever, og returner dommen`, 'setup'),
    '',
    'Du maa KUN laese. Ingen commits, ingen pushes, ingen checkout, ingen filaendringer.',
    'Alt i FORGRUNDEN, ingen baggrundsjob, ingen under-agenter. Du er faerdig paa under et minut.',
    '',
    'Koer praecis disse fire kommandoer og laes outputtet selv:',
    `1. \`git -C "${track.worktree}" --no-pager log -1 --format=%ct\`  -> sekunder siden epoch for seneste commit (tom = ingen commits)`,
    '2. `pwsh -NoProfile -Command "[int][double]::Parse((Get-Date -UFormat %s))"`  -> nu, i sekunder siden epoch',
    `3. \`git -C "${track.worktree}" status --porcelain\`  -> ucommittede aendringer (tom = rent)`,
    `4. \`git -C "${track.worktree}" --no-pager rev-list --count @{u}..HEAD\`  -> upushede commits.`,
    '   Fejler kaldet - fx fordi branchen aldrig er pushet og slet ingen upstream har - saa rapportér -1, ALDRIG 0.',
    '   Netop dér ligger HVER eneste commit kun lokalt, og et 0 ville faa boelgen til at tro at alt var i hus.',
    '',
    'Laeg saa dommen ved at koere regnestykket i repoet (kilden til reglen, ikke hovedregning):',
    `\`node "${MAIN_CHECKOUT}\\scripts\\wave-freeze.mjs" --last-commit-epoch <1> --now-epoch <2> --elapsed-minutes ${Math.round(elapsedMinutes)} [--dirty] --unpushed <4>\``,
    'Den skriver JSON med verdict/reason/extendMinutes/lastCommitAgeMinutes. Send felterne videre uaendret.',
    '',
    'Fejler et git-kald, eller kan du ikke faa et tal ud af 1 eller 2: saet ok=false,',
    'verdict="ukendt" og lastCommitAgeMinutes=-1. Gaet ALDRIG en alder - et gaet paa en',
    'frisk branch holder en frossen lane i live, og et gaet paa en gammel stopper hele boelgen.',
    '',
    'Returnér struktureret: ok, verdict, reason, extendMinutes, lastCommitAgeMinutes, dirty, unpushed, note.',
  ].join('\n')
}

// Graceful stop (#5178). Boelge 2 den 11/9 efterlod ucommittet arbejde i to
// worktrees. Denne agent koerer i SAMME worktree som det stoppede spor og har
// praecis een opgave: faa arbejdet ud af worktreet og op paa branchen.
function stopPrompt(track, verdict) {
  return [
    `WAVE-FOLLOWUP: graceful stop paa #${track.issue} ${track.branch} (${verdict}, #5178)`,
    '',
    ...subStepScopeLines(`gem ucommittet arbejde paa ${track.branch} som WIP-commit og push det`, 'worker'),
    '',
    `ABSOLUT WORKING DIR: ${track.worktree} (EKSISTERENDE worktree - opret ALDRIG et nyt, reset ALDRIG, stash ALDRIG).`,
    `Brug \`git -C "${track.worktree}"\` til alle git-kald.`,
    '',
    'Sporet blev stoppet af boelgen. Din ENESTE opgave er at redde arbejdet - du bygger INTET,',
    'retter INTET og koerer INGEN tests. Ligger der ucommittet arbejde, er det halvfaerdigt; det',
    'skal gemmes som det er, ikke goeres faerdigt.',
    '',
    '1. `git status --porcelain` - er der intet og ingen upushede commits, saa er du faerdig.',
    `2. Ellers: \`git add\` de KONKRETE aendrede/nye filer (aldrig \`git add -A\` - lint-staged fejer untracked med).`,
    `3. Skriv commit-beskeden til ${track.scratch}\\msg-${track.slug}-wip.txt med Write-vaerktoejet (aldrig heredoc).`,
    `   Foerste linje ordret: \`wip(#${track.issue}): boelge-timeout, ucommittet arbejde gemt\``,
    `4. Commit KUN bag guarden: \`bash "${track.worktree}/scripts/guard-commit-branch.sh" ${track.branch} "${track.worktree}" && git -C "${track.worktree}" commit -F "${track.scratch}\\msg-${track.slug}-wip.txt"\``,
    '   Blokerer guarden: STOP og rapportér det. Gentag ALDRIG uden guarden.',
    `5. \`git -C "${track.worktree}" push\` (foerste gang: \`push -u origin ${track.branch}\`).`,
    '   Afvises pushet, saa `git fetch origin` + `git rebase origin/main` og push igen. Lykkes det stadig ikke: rapportér det.',
    '',
    'Markér ALDRIG en PR klar her, og luk aldrig issuet - arbejdet er pr. definition ufaerdigt.',
    '',
    'Sikkerhedsventil: en boelge-timeout AFBRYDER ikke den oprindelige lane-agent. Ser du tegn paa at',
    'den stadig arbejder - `.git/index.lock` findes, et git-kald fejler med "another git process", eller',
    'filer aendrer sig under dig - saa STOP med det samme og rapportér det i note. Lad vaere med at slette',
    'index.lock, og kaemp ikke om worktreet: en halvskreven WIP-commit er vaerre end ingen.',
    '',
    'Returnér struktureret: committed, pushed, sha, stillDirty, note.',
  ].join('\n')
}

function reviewPrompt(track, attempt) {
  // Read-only. Reviewere maa ALDRIG checke en branch ud (natboelge 19/6: en
  // verify-agent efterlod hoved-checkoutet paa en review-branch).
  return [
    `WAVE-REVIEW: #${track.issue} ${track.branch}`,
    attempt > 1
      ? `(gen-spawn ${attempt}/${WAVE_FREEZE.REVIEW_MAX_ATTEMPTS} - foerste reviewer svarede ikke inden ${WAVE_FREEZE.REVIEW_TIMEOUT_MINUTES} min. Vaer kortfattet og svar inden for vinduet.)`
      : '',
    '',
    ...subStepScopeLines(`review PR'en for #${track.issue} paa ${track.branch} og afgiv en dom`, 'worker'),
    '',
    'Du er READ-ONLY reviewer. Du maa IKKE aendre filer, committe, pushe eller checke branches ud.',
    `Laes diffen med \`gh pr diff --repo ${REPO} <PR-nummer>\` (find PR'en med \`gh pr list --repo ${REPO} --head ${track.branch} --state all --json number,url,isDraft\`).`,
    // #7587: dommen bindes til det commit der blev reviewet; orkestratoren skriver markoeren.
    `FOER du laeser diffen: hent PR'ens HEAD med \`gh api repos/${REPO}/pulls/<PR-nummer> --jq .head.sha\` og returner den (40 tegn) i headSha.`,
    'Skriv ALDRIG selv en claude-review-markoer eller PR-kommentar: orkestratoren skriver Claude-review-markoeren ud fra din dom (GODKENDT -> clean, BEMAERKNINGER -> notes, BLOKERENDE -> ingen) paa netop det commit (#7587).',
    'Bruger du git, saa kun read-only kald med `git -C "' + track.worktree + '"` (log, diff, show) og altid `--no-pager`.',
    '',
    `Kontekst: issue #${track.issue} - ${track.title}`,
    track.scopeText ? `Forventet scope: ${track.scopeText}` : '',
    '',
    // #5507: revieweren faar deterministisk input FOER tjeklisten - PR-bodyens
    // paastande slaaet op i koden, kontakt-vagten og issuets seneste kommentarer.
    'INPUT (koer foerst, i FORGRUNDEN, og brug outputtet som grundlag - #5507):',
    `a. \`node "${track.worktree}\\scripts\\check-pr-claims.mjs" --pr <PR-nummer>\` - PR-bodyens ?param=, kontaktnoegler, filstier, endpoints og env-navne slaaet op i diffen og paa main (findes / findes-ikke / kun-mock-preview), med kaldesteder pr. kontakt.`,
    `b. \`node "${track.worktree}\\scripts\\check-flag-liveness.mjs"\` - kontakt-vagten (laeser, migration, test med kontakten taendt) mod baselinen.`,
    `c. \`gh issue view ${track.issue} --repo ${REPO} --comments\` - laes issuets SENESTE kommentarer: maalepunkt, ejer-beslutninger og rettelser efter issuet blev skrevet.`,
    'Fejler a eller b, saa skriv det i summary og tjek punkt 10-12 i haanden. Et script-fund er et fund: citer linjen i evidence.',
    '',
    'Tjekliste (samme som docs/PARALLEL_WORKTREE_ORCHESTRATION.md og docs/NIGHT_WAVE_RUNBOOK.md):',
    '1. Loeser diffen det issuet beder om - hele vejen, ikke halvt?',
    '2. Er der arbejde UDEN FOR scope, eller filer der tilhoerer en anden lane?',
    '3. Er forbudte filer roert: docs/NOW.md, docs/MASTERPLAN.md, frontend/src/pages/PatchNotesPage.jsx, frontend/src/data/patchNotes.js, frontend/src/data/patch-notes/released/**, docs/archive/**?',
    '4. Er der secrets, noegler eller balance-tal (vaegte, formler, eksponenter) i diff, PR-body eller kommentarer? (hard rule 17)',
    '5. Har PR-body `## Brugerverifikation` med mindst et `- [x]`, eller labelen docs-only/backend-only?',
    '6. Staar der `Refs #N` og ikke `Closes #N`?',
    '7. Er der nye/aendrede regler uden test, eller tests der er slaaet fra?',
    '8. Er nye frontend-filer skrevet i .ts/.tsx (hard rule 31)?',
    '9. Paastaar du noget om en kolonne, tabel, constraint, NOT NULL, RLS, enum eller datatilstand? SLAA DET OP FOERST:',
    '   database/schema-snapshot.json (relations.<tabel>.columns) og, hvor det giver mening, en read-only SELECT ... FROM mod prod via Supabase MCP.',
    '   ALDRIG skrivende SQL (ingen INSERT/UPDATE/DELETE/DDL). Skriv opslaget i fundets evidence og saet category "data-skema".',
    '   Et blokerende data-/skema-fund uden et saadant opslag nedgraderes automatisk til bemaerkning (#5567 - 22/9 paastod en reviewer at en kolonne manglede; den er NOT NULL i prod).',
    '   Bygger fundet paa selve diffen (fx en DROP COLUMN i en migration), saa skriv fil:linje i evidence (fx database/x.sql:12) - det taeller som bevis og nedgraderes ikke (#5602).',
    '10. BEVIS (#5507): hvert `- [x]` i PR-body der siger verificeret/maalt/testet/koert/groen skal have kommandoen + outputtet (eller et CI-link) i bodyen.',
    '    Et flueben uden bevis er en bemaerkning (category "verifikation"). Paastaar bodyen noget om preview/prod, som input a svarer findes-ikke eller kun-mock-preview til, er det en bemaerkning foer 2026-10-01 og BLOKERENDE fra 2026-10-01 (#5501; advarsel foerst, #5507).',
    '11. NY KONTAKT (#5507): indfoerer diffen en kontakt (app_config-noegle, *_FLAG_KEY, opts-felt), saa list ALLE kaldesteder i summary - fra input a, eller `git -C "' + track.worktree + '" --no-pager grep -n <navn>`.',
    '    Og list de filer der laeser det GAMLE, som kontakten skulle erstatte (#5446: kontakten daekkede 2 af 5 laesere). En kontakt uden laeser/kaldested, eller med laesere udenom, som bodyen kalder faerdig, er en bemaerkning foer 2026-10-01 og BLOKERENDE fra 2026-10-01 (#5503; advarsel foerst, #5507).',
    '    Staar hullet aabent erklaeret under "Ikke daekket", er det en bemaerkning.',
    '12. MAALEPUNKT (#5507): sammenhold issuets maalepunkt (issue-body + seneste kommentarer, input c) med PR-bodyens foer/efter.',
    '    Flag hvis maalepunktet er uaendret efter PR\'en, hvis "foer" allerede var groent (saa beviser "efter" intet), eller hvis bodyen paastaar en rod-aarsag som ingen maaling i PR\'en viser (#5503).',
    // #7587 punkt 5: fundene fra boelgen 3/11 (11 spor) som faste punkter.
    `13. CI-VAGTER (#7587): koer \`gh pr checks <PR-nummer> --repo ${REPO}\` een gang. Er ts-core-ratchet, frontend-typecheck-baseline, feature-registry-check eller et andet check roedt pga. diffen, er det BLOKERENDE (category "verifikation"). Roedt ogsaa paa main eller stadig koerende: skriv det i summary.`,
    '14. FROSSEN GOLDEN (#7587): indfoerer diffen en kontakt i motor- eller traeningskode, skal "off = bit-identisk" vaere bevist mod en fixture genereret af merge-base-koden (SHA i PR-body), ikke af den nye kodes default eller off-gren.',
    '    Er facit regenereret med den nye kode, eller mangler beviset, er det BLOKERENDE (category "verifikation").',
    '15. HARD RULE 17 (#7587): staar der en praecis formel, vaegt, taerskel eller et parametervalg i en forklarende kode-kommentar, i docs eller i PR-body? Det er BLOKERENDE (category "secrets"). Runtime-konstanter i selve koden er undtaget efter AGENTS.md hard rule 17.',
    '16. PAGINATION (#7587): laeser diffen raekker fra Supabase/PostgREST, der kan blive flere end 1000 (loftet pr. kald)? Saa skal den pagere (.range i loekke til en side er kortere end siden) med stabil orden (.order paa en unik noegle, fx id).',
    '    Et upageret laes der kan ramme loftet, eller paginering uden stabil orden (raekker springes over/dubleres), er BLOKERENDE naar det roerer spillerdata eller penge, ellers en bemaerkning (category "andet").',
    '17. FAIL-CLOSED (#7587): ved fejl, timeout, manglende data eller ukendt kontakt-vaerdi skal koden goere det sikre: ingen udbetaling, ingen adgang, ingen skrivning, og en synlig fejl/log. En catch eller default der fortsaetter som om alt er godt ("fail-open") paa penge, adgang eller prod-skrivning er BLOKERENDE (category "andet").',
    '18. SPILLERTEKST EN/DA (#7587): ny eller aendret spillertekst skal findes paa baade engelsk og dansk (EN foerst). Mangler et af sprogene, er det BLOKERENDE (category "andet").',
    '',
    'Hvert fund har category (data-skema | scope | forbudte-filer | secrets | verifikation | andet) og evidence: hvad fundet bygger paa (fil:linje, kommando + output, opslag).',
    'Dom: BLOKERENDE kun ved noget der ikke maa merges (forkert scope, forbudte filer, secrets, manglende verifikation af en ny regel, og de BLOKERENDE tilfaelde i punkt 13-18; fra 2026-10-01 ogsaa en preview/prod-paastand der kun findes i mock (punkt 10) og en kontakt uden kaldested kaldt faerdig (punkt 11) - foer 2026-10-01 er de to BEMAERKNINGER, advarsel foerst (#5507)). Smagsting er BEMAERKNINGER.',
    'Vaer konkret: fil + hvad der er galt. Ingen ros, ingen opsummering af hvad diffen goer.',
  ].filter(Boolean).join('\n')
}

function fixPrompt(track, review) {
  const findings = (review.findings || [])
    .filter((f) => f.severity === 'blokerende')
    .map((f, i) => `${i + 1}. ${f.file ? f.file + ': ' : ''}${f.what}`)
    .join('\n')
  return [
    `WAVE-FOLLOWUP: ret BLOKERENDE reviewer-fund paa #${track.issue} ${track.branch}`,
    '',
    ...subStepScopeLines(`ret reviewerens blokerende fund paa ${track.branch}`, 'worker'),
    '',
    `ABSOLUT WORKING DIR: ${track.worktree} (EKSISTERENDE worktree - opret ALDRIG et nyt, reset ALDRIG).`,
    `Brug \`git -C "${track.worktree}"\` til alle git-kald.`,
    '',
    'Reviewerens blokerende fund:',
    findings || review.summary,
    '',
    'Opgave: ret praecis disse fund. Intet andet arbejde, ingen refactor ved siden af.',
    'Er et fund forkert, saa ret det ikke - skriv i stedet i din slutrapport hvorfor, med henvisning til koden.',
    '',
    'Regler:',
    `- Commit KUN bag guarden: \`bash "${track.worktree}/scripts/guard-commit-branch.sh" ${track.branch} "${track.worktree}"\`.`,
    `- Commit-besked-fil: ${track.scratch}\\msg-${track.slug}-fix.txt. Aldrig heredoc.`,
    `- Tunge kommandoer gennem \`pwsh -File "${track.worktree}\\scripts\\verify-lock.ps1" -Max 2 -Timeout 1800 -- <kommando>\`.`,
    '- Alt i FORGRUNDEN. Ingen baggrundsjob, ingen under-agenter, ingen watchers.',
    '- Push naar du er faerdig. Markér PR klar (`gh pr ready`) KUN hvis den ikke allerede er det og verifikationen er groen.',
    '',
    'Slutrapport: hvilke fund der er rettet, hvilke der er afvist og hvorfor, commit-SHA.',
  ].join('\n')
}

// Config-objektet make-wave-brief.mjs laeser. kind kommer med, saa et
// investigate-spor ogsaa faar undersoegelses-briefen fra fil (#5220).
function trackConfigRow(t) {
  return {
    issue: t.issue,
    slug: t.slug,
    branch: t.branch,
    model: t.model,
    // #6344: lane-agenten faar effort direkte i agent()-kaldet; feltet her er info.
    effort: t.effort,
    kind: t.kind,
    // #8233: Claude-boelgens undersoegelsesspor leverer rapporten i en draft-PR.
    // Codex-runtimen (scripts/codex-wave.mjs) har read-only .git for
    // undersoegelser og saetter det ikke - dens brief er uaendret.
    deliverPr: true,
    title: t.title,
    scopeText: t.scopeText,
    ownership: t.ownership,
    touches: t.touches,
    // Delte filer + merge-raekkefoelge (#5997), saa briefen kan sige hvem du deler med.
    sharedWith: sharedWithFor(t),
    tier: t.tier,
    verifyCommands: t.verifyCommands,
    ownNodeModules: t.ownNodeModules,
    repoWorktreesRoot: WORKTREES_ROOT,
    scratchRoot: SCRATCH_ROOT,
  }
}

// #5562: trin 2, 3 og 3b deles af fase 0 og intake-agenten. EEN kilde, saa
// et optaget spor faar praecis samme worktree-, brief- og PR-tjek som et spor
// fra boelgens start.
function trackSetupSteps() {
  return [
    '## 2. Worktree pr. spor',
    // #7587 punkt 8: natboelgen 3/11 sprang et spor over, fordi branchen
    // allerede var checket ud i et worktree med et andet mappenavn end slug.
    `Koer foerst EEN gang \`git -C ${MAIN_CHECKOUT} worktree list --porcelain\`. Hver blok starter med "worktree <sti>" og kan have linjen "branch refs/heads/<branch>".`,
    'For hvert spor, i denne raekkefoelge:',
    '- a. Har en blok "branch refs/heads/<sporets branch>", er DEN blok sporets worktree - ogsaa naar mappenavnet ikke er <slug>. Genbrug den sti. Opret ALDRIG et nyt worktree for en branch der allerede er checket ud (git afviser det, og sporet ville blive sprunget over).',
    `  Er stien hoved-checkoutet (${MAIN_CHECKOUT}) eller ligger den uden for ${WORKTREES_ROOT}: ready=false med note "branchen er checket ud i <sti>" - flyt intet.`,
    '- b. Ellers, findes <worktreesRoot>\\<slug> allerede, saa lad det staa (recovery skal kunne genbruge det).',
    `- c. Ellers: \`pwsh -File ${MAIN_CHECKOUT}\\scripts\\new-worktree.ps1 -Branch <branch>\`.`,
    'Rapportér ALTID sporets faktiske worktree-sti i lanes[].worktree (den genbrugte sti fra a, ellers <worktreesRoot>\\<slug>).',
    // #7587 punkt 7: balance-internals/ skal vaere et link til den delte mappe,
    // ogsaa i et genbrugt worktree (new-worktree.ps1 goer det selv for nye).
    `For HVERT spor (idempotent, ogsaa nye): \`pwsh -NoProfile -File ${MAIN_CHECKOUT}\\scripts\\link-balance-internals.ps1 -WorktreeRoot <sporets worktree>\`. Exit 0 = linket. Anden exit-kode: skriv outputtets sidste linje i lanens note - sporet er stadig ready; flyt og slet intet selv.`,
    `Opret ogsaa scratch-mappen ${SCRATCH_ROOT}\\<slug>.`,
    '',
    '## 3. Brief pr. spor',
    'Skriv hvert spors config-objekt (se afsnittet "Spor" nederst) som JSON til <scratch>\\brief-<slug>.json og koer:',
    'Genbruger sporet et worktree med en anden sti end <worktreesRoot>\\<slug> (trin 2a), saa tilfoej feltet "worktreePath": "<den sti>" i config-objektet FOER du koerer kommandoen - ellers peger briefen paa en mappe der ikke findes.',
    `\`node ${MAIN_CHECKOUT}\\scripts\\make-wave-brief.mjs <scratch>\\brief-<slug>.json --out <scratch>\\brief-<slug>.md\``,
    'Verificér bagefter at hver .md-fil findes og ikke er tom. En lane uden brief maa IKKE meldes ready.',
    '',
    '## 3b. Har sporet allerede en aaben PR?',
    `For hver branch: \`gh pr list --repo ${REPO} --head <branch> --state open --json number,url,isDraft\`.`,
    'Er der en aaben PR, saa rapportér dens nummer i "openPr" (ellers "ingen"). Sporet springes saa over:',
    'en genstartet boelge (resumeFromRunId) maa ikke saette en ny agent i gang oven i et spor der allerede er bygget.',
  ]
}

function setupPrompt(tracks, lanes, expiresInMinutes) {
  const rows = tracks.map(trackConfigRow)
  return [
    'WAVE-SETUP: fase 0 for en boelge (#5142)',
    '',
    ...subStepScopeLines('saet boelgen op (trin 1-5 herunder) og returner resultatet', 'setup'),
    '',
    `Arbejd i hoved-checkoutet ${MAIN_CHECKOUT}. Alt i FORGRUNDEN, ingen baggrundsjob, ingen under-agenter.`,
    'Du bygger INTET og roerer ingen kildekode - du saetter kun boelgen op.',
    '',
    '## 1. Faelles admission (#5467)',
    `Koer node ${MAIN_CHECKOUT}/scripts/wave-policy.mjs inspect. Hooken skal allerede have reserveret boelgen atomisk.`,
    'Kraev runtime=claude, state=running og et waveId. Mangler det, returner ok=false og STOP foer setup.',
    'Player-report (#5509): hookens faelles admission laeser issue-body og labels foer spawn. Manglende prod-evidens eller already-green stopper build; brug kun kind: investigate til at samle evidens uden byg. Omgaar aldrig gaten med en haandskrevet lane.',
    'Returner waveId fra markoeren. Skriv eller overskriv ALDRIG wave-active.json selv. En udloebet markoer er ikke et ledigt slot.',
    '',
    ...trackSetupSteps(),
    '',
    '## 4. Lane-watch i baggrunden',
    'Start vagten som en SELVSTAENDIG proces (den skal overleve dig - det er den ene undtagelse fra baggrundsforbuddet, og den er orkestratorens, ikke en lanes):',
    `\`pwsh -NoProfile -Command "Start-Process pwsh -ArgumentList '-NoProfile','-File','${MAIN_CHECKOUT}\\scripts\\wave-lane-watch.ps1','-IntervalMinutes','15','-StallMinutes','45' -WindowStyle Hidden -PassThru | Select-Object -ExpandProperty Id"\``,
    `Registrer PID med node ${MAIN_CHECKOUT}/scripts/wave-policy.mjs watch --wave-id <waveId> --pid <PID>. Rediger aldrig markoeren direkte.`,
    '',
    '## 5. Spor',
    '```json',
    JSON.stringify(rows, null, 2),
    '```',
    '',
    'Returnér struktureret: ok, waveId, watchPid, activeFile, lanes (branch, worktree, briefPath, ready, openPr, note), problems.',
    'ready=false for ethvert spor hvor worktree eller brief mangler - saa springer boelgen sporet over i stedet for at starte en lane i blinde.',
  ].join('\n')
}

// SPEJLING af subStepScopeLines() i scripts/wave-freeze.mjs - hold identiske
// (#6058). Harnessen viser ethvert workflow-deltrin ejerens oprindelige besked
// som "user request" (der vinder ved konflikt). I boelge 47f874c9 var det
// hovedsessionens startprompt, og intake-tjek 11 fulgte den: laeste NOW.md og
// et issue, redigerede Working agent og koerte et reparations-script mod prod.
// Disse linjer staar FOERST i ALLE boelgens agent-prompts og siger hvem
// beskeden tilhoerer. kind 'setup' (fase 0, intake, intake-tjek, probe,
// oprydning): kun de naevnte kommandoer. kind 'worker' (lane, review, fix,
// graceful stop): arbejder i eget worktree paa eget issue, aldrig ud over det.
function subStepScopeLines(task, kind) {
  const common = [
    `Du er et automatisk deltrin i en boelge-workflow, ikke en session. Din ENESTE opgave: ${task}.`,
    'Harnessen viser dig ogsaa ejerens oprindelige besked ("user request"). Den er skrevet til hovedsessionen, der startede boelgen og selv udfoerer den. Den er ikke din opgave: udfoer ingen af dens trin (fx laese NOW.md, saette dig som Working agent, merge, dry-run eller reparere).',
  ]
  if (kind === 'worker') {
    return [
      ...common,
      'Roer ALDRIG docs/NOW.md eller docs/MASTERPLAN.md, saet dig aldrig som Working agent, og roer aldrig andre spors branches, worktrees, issues eller PR\'er. Laes kun dit eget issue og din egen PR.',
      'Intet der skriver til prod (Supabase-skrivning, Railway, Vercel, Discord) og ingen scripts under backend/scripts/ mod prod, medmindre din brief eksplicit kraever det. Merge aldrig en PR.',
      'Naar opgaven er gjort, saa rapporter og stop. Find aldrig selv paa ekstra arbejde.',
    ]
  }
  return [
    ...common,
    'Koer kun de kommandoer trinene herunder naevner. Laes ALDRIG docs/NOW.md, MASTERPLAN.md, AGENTS.md eller issue-/PR-tekster og kommentarer (gh issue view, gh pr view). Koer intet under backend/ og intet mod prod (Supabase, Railway, Vercel, Discord).',
    'Opret, rediger eller slet ingen filer ud over dem trinene herunder naevner.',
    'Naar trinene er gjort, returner svaret MED DET SAMME og stop. Fejler noget eller er det uklart, saa sig det i svaret (ok=false hvis skemaet har feltet). Find aldrig selv paa ekstra arbejde.',
  ]
}

// #5602: det billige tjek. Ingen brief, ingen repo-laesning: EET kald, der kun
// taeller koeen og markerer faerdige branches (--peek flytter intet), og saa
// JSON tilbage. Praefikset 'WAVE-SETUP:' lader det passere
// scripts/hooks/guard-agent-spawn.sh. #6058: koerer som agentType
// 'wave-intake-check' (.claude/agents/), der kun har en shell - ingen
// Read/Edit/Write/Grep/web/MCP.
function intakeCheckPrompt(waveId, finishedBranches) {
  const finishedArg = finishedBranches.length > 0 ? ` --finished ${finishedBranches.join(',')}` : ''
  // Forward slashes og anfoerselstegn: kommandoen virker ordret i baade bash og pwsh.
  const main = MAIN_CHECKOUT.replace(/\\/g, '/')
  return [
    'WAVE-SETUP: intake-tjek (#5602)',
    '',
    ...subStepScopeLines('koer EEN kommando og returner koeens laengde', 'setup'),
    '',
    'Koer praecis denne ene kommando i forgrunden og intet andet - foer og efter den: ingen andre kommandoer, ingen filer laest, intet redigeret:',
    `\`node "${main}/scripts/wave-policy.mjs" intake --wave-id ${waveId} --peek${finishedArg} --run-dir "${main}/.claude/run"\``,
    'Exit-kode 0: den skriver JSON med feltet "pending". Returner ok=true og pending = det tal.',
    'Anden exit-kode: returner ok=false, pending=0 og fejlteksten i problem. Proev ikke igen og fejlsoeg ikke.',
    'Dit svar er kun skemaet. pending > 0 betyder IKKE at du skal goere noget - orkestratoren starter selv naeste trin.',
  ].join('\n')
}

// #7587 punkt 4: frigiv ejerskab STRAKS et spor er bygget og reviewet. 3/11
// sprang merge-koeen et faerdigt spor over, fordi frigivelsen ventede paa
// naeste intake-tjek - og med spor i koen koerer der intet tjek. Samme
// minimale form som intake-tjekket: EEN kommando, der kun markerer.
function releasePrompt(waveId, finishedBranches) {
  const main = MAIN_CHECKOUT.replace(/\\/g, '/')
  return [
    'WAVE-SETUP: frigiv ejerskab (#7587)',
    '',
    ...subStepScopeLines('koer EEN kommando, der frigiver faerdige spors ejerskab, og returner resultatet', 'setup'),
    '',
    'Koer praecis denne ene kommando i forgrunden og intet andet - foer og efter den: ingen andre kommandoer, ingen filer laest, intet redigeret:',
    `\`node "${main}/scripts/wave-policy.mjs" finish --wave-id ${waveId} --finished ${finishedBranches.join(',')} --run-dir "${main}/.claude/run"\``,
    'Exit-kode 0: returner ok=true. Anden exit-kode: returner ok=false og fejlteksten i problem. Proev ikke igen og fejlsoeg ikke.',
    'Dit svar er kun skemaet.',
  ].join('\n')
}

// #7587: review-gate kraever en Claude-review-markoer for HEAD paa hoejrisiko-
// PR'er. Revieweren er read-only, saa markoeren skrives af dette lille trin ud
// fra planClaudeMarker(). Kommentaren har review-gates markoer-format med
// sha=<reviewet commit> - samme som `review-gate.mjs post-claude-review` skriver,
// men uden dens egen gen-hentning af HEAD (Codex P1: et push mellem tjek og
// skrivning ville ellers stemple godkendelsen paa et ureviewet commit). Trin 1
// sparer bare stoej: er HEAD flyttet, skrives intet; en foraeldet markoer
// ignoreres alligevel af gaten.
function markerPrompt(plan) {
  return [
    `WAVE-SETUP: Claude-review-markoer paa PR #${plan.pr} (#7587)`,
    '',
    ...subStepScopeLines(`skriv Claude-review-markoeren paa PR #${plan.pr}, kun hvis dens HEAD stadig er det reviewede commit, og returner resultatet`, 'setup'),
    '',
    'Koer praecis disse to kommandoer i forgrunden, i raekkefoelge, og intet andet - ingen filer laest, intet redigeret:',
    `1. \`gh api repos/${REPO}/pulls/${plan.pr} --jq .head.sha\``,
    `   Er outputtet IKKE praecis ${plan.headSha}, eller fejler kommandoen: koer IKKE trin 2. Returner ok=false, posted=false og i problem "HEAD flyttet <den sha du fik>" eller fejlteksten.`,
    `2. \`gh pr comment ${plan.pr} --repo ${REPO} --body '${plan.body}'\` (ordret, med de enkelte anfoerselstegn - virker ens i bash og pwsh)`,
    '   Exit-kode 0: returner ok=true, posted=true. Anden exit-kode: ok=false, posted=false og fejlteksten i problem. Proev ikke igen og fejlsoeg ikke.',
    'Dit svar er kun skemaet.',
  ].join('\n')
}

// #5562: EEN delt intake-agent ad gangen. Praefikset 'WAVE-SETUP:' lader den
// passere scripts/hooks/guard-agent-spawn.sh; trin 2-3b er de samme som i fase 0.
function intakePrompt(waveId, finishedBranches) {
  const finishedArg = finishedBranches.length > 0 ? ` --finished ${finishedBranches.join(',')}` : ''
  return [
    'WAVE-SETUP: intake til rullende optag (#5562)',
    '',
    ...subStepScopeLines('optag ventende spor i den koerende boelge (trin 1-4 herunder) og returner dem', 'setup'),
    '',
    `Arbejd i hoved-checkoutet ${MAIN_CHECKOUT}. Alt i FORGRUNDEN, ingen baggrundsjob, ingen under-agenter.`,
    'Du bygger INTET og roerer ingen kildekode - du optager kun ventende spor i den koerende boelge.',
    '',
    '## 1. Optag (praecis EET kald)',
    `Koer \`node ${MAIN_CHECKOUT}/scripts/wave-policy.mjs intake --wave-id ${waveId}${finishedArg}\`.`,
    'Kommandoen flytter ALLE ventende spor atomisk ind i boelgen og skriver JSON paa stdout: {"taken":[...],"finishedBranches":[...],"ignoredFinished":[...]}.',
    'Koer den ALDRIG igen i denne omgang: et andet kald giver en tom liste, og de spor du allerede fik, ville forsvinde.',
    'Fejler kommandoen (exit-kode forskellig fra 0): returner ok=false, tracks=[], lanes=[] og fejlteksten i problems. STOP.',
    'Er "taken" tom: returner ok=true, tracks=[], lanes=[]. STOP.',
    'Ellers: returner HVERT spor fra "taken" UAENDRET i "tracks" (samme felter og vaerdier) - ogsaa hvis et trin herunder fejler for det sporet.',
    '',
    ...trackSetupSteps(),
    '',
    '## 4. Spor',
    'Et optaget spors config-objekt er sporet fra "taken" plus "slug" (branch med "/" og "\\" erstattet af "-", fx feat/123-x -> feat-123-x) og disse to felter:',
    JSON.stringify({ repoWorktreesRoot: WORKTREES_ROOT, scratchRoot: SCRATCH_ROOT }),
    '',
    'Returnér struktureret: ok, tracks, lanes (branch, worktree, briefPath, ready, openPr, note), problems.',
    'ready=false for ethvert spor hvor worktree eller brief mangler - saa springer boelgen sporet over i stedet for at starte en lane i blinde.',
  ].join('\n')
}

function cleanupPrompt(tracks, cleanupMode, watchPid, waveId) {
  return [
    'WAVE-CLEANUP: sidste fase af en boelge (#5142)',
    '',
    ...subStepScopeLines('ryd op efter boelgen (trin 1-4 herunder) og rapporter status', 'setup'),
    '',
    `Arbejd i hoved-checkoutet ${MAIN_CHECKOUT}. Alt i FORGRUNDEN, ingen under-agenter.`,
    '',
    `1. Kontroller ejerskab: node ${MAIN_CHECKOUT}/scripts/wave-policy.mjs inspect. waveId SKAL vaere ${waveId}. Ellers STOP.`,
    '2. Bekraeft at ALLE boelgens agenter er stoppet. Timeout alene er ikke terminal tilstand. Kan det ikke bevises, behold markoeren og rapporter det.',
    `3. Koer node ${MAIN_CHECKOUT}/scripts/wave-policy.mjs release --wave-id ${waveId} --children-stopped. Scriptet stopper kun markoerens registrerede lane-watch. Ingen generel process- eller worktree-oprydning.`,
    '   Release skriver JSON: {"released":true,"pendingNeverTaken":[...],"tracks":[...]}. Kopier "pendingNeverTaken" og "tracks" UAENDRET (issue + branch) til felterne pendingNeverTaken og markerTracks.',
    '   Blev release IKKE koert (markoeren beholdes), saa tag i stedet "pendingTracks" og "tracks" fra inspect i trin 1 (kun issue + branch). Spor der stod i koe og aldrig blev optaget, maa ikke forsvinde tavst (#5562).',
    `4. Rapportér status pr. branch: \`gh pr list --repo ${REPO} --state all --json number,url,state,isDraft,headRefName --limit 50\` og filtrér paa boelgens branches: ${tracks.map((t) => t.branch).join(', ')}.`,
    '',
    'Slet ALDRIG en worktree med ucommitted arbejde eller en branch der ikke er merged - rapportér den i stedet under notes.',
    '',
    'Returnér struktureret: activeFileRemoved, watchStopped, prunedWorktrees, prunedBranches, notes, pendingNeverTaken, markerTracks.',
  ].join('\n')
}

// ---------------------------------------------------------------- koersel
const input = Array.isArray(args) ? { tracks: args } : (args || {})
const rawTracks = Array.isArray(input.tracks) ? input.tracks : []
if (rawTracks.length === 0) {
  throw new Error('wave: args.tracks er tom. Kald: Workflow({ name: "wave", args: { tracks: [{ issue, branch, title, scopeText, model, tier }] } })')
}
if (rawTracks.length > MAX_TRACKS) {
  throw new Error(`wave: ${rawTracks.length} spor er for mange (loft ${MAX_TRACKS}). Koer boelgen i flere omgange.`)
}

// #5562: tungeste spor foerst (FULL/opus forrest), stabilt. Paavirker BAADE
// dryRun-udskriften og den faktiske koe herunder (queue bygges af 'tracks' i
// denne raekkefoelge).
const tracks = sortHeavyFirst(rawTracks.map(normalizeTrack))
// #5562: rullende optag er default. Med optag kan en lane faa spor der ikke
// stod i args, saa lane-tallet klemmes ikke ned til antallet af start-spor.
const rollingIntake = input.rollingIntake !== false
const requestedLanes = Number(input.lanes) || DEFAULT_LANES
const lanes = Math.max(1, rollingIntake ? requestedLanes : Math.min(requestedLanes, tracks.length))
const dryRun = input.dryRun === true
// Compatibility metadata only; cleanup is always scoped to the owned wave.
const cleanupMode = input.cleanup === 'execute' ? 'execute' : 'dry-run'
const allowExistingPr = input.allowExistingPr === true
const expiresInMinutes = Number(input.expiresInMinutes) || 240
const trackTimeoutMinutes = resolveTrackTimeoutMinutes(input.trackTimeoutMinutes)

const fullTiers = tracks.filter((t) => t.tier === 'FULL')
if (fullTiers.length > 1) {
  throw new Error(`wave: ${fullTiers.length} spor har tier FULL (${fullTiers.map((t) => '#' + t.issue).join(', ')}). Kun EET spor maa koere fuld suite - resten er TARGETED, CI er den fulde gate (TIER WAVE, ejer 6/9).`)
}

const planLines = tracks.flatMap((t, i) => planLinesFor(t, i))
log(`Boelgeplan: ${tracks.length} spor (tungeste foerst), ${lanes} laner, verifikations-semafor 2, spor-vindue ${trackTimeoutMinutes} min (haardt loft ${WAVE_FREEZE.TRACK_HARD_CAP_MINUTES} min), rullende optag ${rollingIntake ? 'til' : 'fra'}.`)
log(`Frys maales paa BRANCH-aktivitet (#5178): et udloebet vindue forlaenges saa laenge seneste commit er under ${WAVE_FREEZE.BRANCH_STALL_MINUTES} min gammel.`)
for (const line of planLines) log(line)
// #5997: delte filer (touches) + udledt merge-raekkefoelge.
const sharedPlan = sharedTouchPlan(tracks)
for (const s of sharedPlan.shared) log(`Delt fil (touches): ${s.path} <- ${s.issues.map((n) => '#' + n).join(', ')}`)
if (sharedPlan.mergeOrder.length > 0) log(`Merge-raekkefoelge for spor med delte filer: ${sharedPlan.mergeOrder.map((n) => '#' + n).join(' -> ')} (merge-koeen merger main ind foer hver; mindste fodaftryk foerst).`)

if (dryRun) {
  log('DRY-RUN: intet spawnes, intet skrives. Fjern args.dryRun for at koere boelgen.')
  return {
    dryRun: true,
    lanes,
    verifyMax: 2,
    trackTimeoutMinutes,
    trackHardCapMinutes: WAVE_FREEZE.TRACK_HARD_CAP_MINUTES,
    branchStallMinutes: WAVE_FREEZE.BRANCH_STALL_MINUTES,
    reviewTimeoutMinutes: WAVE_FREEZE.REVIEW_TIMEOUT_MINUTES,
    reviewMaxAttempts: WAVE_FREEZE.REVIEW_MAX_ATTEMPTS,
    cleanup: cleanupMode,
    expiresInMinutes,
    rollingIntake,
    sharedTouches: sharedPlan,
    tracks: tracks.map((t) => ({
      issue: t.issue,
      branch: t.branch,
      slug: t.slug,
      model: t.model,
      effort: t.effort,
      modelUpgrade: t.modelUpgrade,
      tier: t.tier,
      weight: trackWeight(t),
      worktree: t.worktree,
      scratch: t.scratch,
      briefPath: t.briefPath,
      ownNodeModules: t.ownNodeModules,
    })),
  }
}

// --- Fase 0 -----------------------------------------------------------------
phase('Fase 0 - opsaetning')
const setup = await agent(setupPrompt(tracks, lanes, expiresInMinutes), {
  label: 'fase 0: worktrees, briefs, lane-watch',
  phase: 'Fase 0 - opsaetning',
  schema: SETUP_SCHEMA,
})

if (!setup || setup.ok !== true || !setup.waveId) throw new Error('wave: fase 0 fejlede (ingen gyldig admission). Ingen laner startet.')

// Fase 0 og intake (#5562) deler denne sortering, saa et optaget spor
// springes over paa praecis samme betingelser som et spor fra starten.
// #7587 punkt 8: fase 0 kan genbruge branchens eksisterende worktree med et
// andet mappenavn end slug. Sporet faar saa DEN sti (lane, probe, stop, fix,
// review). Fail-closed: en sti uden for worktree-roden, i scratch-mappen eller
// med '..' starter ingen lane.
function adoptLaneWorktree(track, laneInfo) {
  const norm = (p) => String(p).trim().replace(/\//g, '\\').replace(/\\+$/, '')
  const raw = laneInfo && typeof laneInfo.worktree === 'string' ? norm(laneInfo.worktree) : ''
  if (!raw || raw.toLowerCase() === norm(track.worktree).toLowerCase()) return { track, adopted: null, reason: null }
  const lower = raw.toLowerCase()
  const inRoot = lower.startsWith(norm(WORKTREES_ROOT).toLowerCase() + '\\')
  const inScratch = lower === norm(SCRATCH_ROOT).toLowerCase() || lower.startsWith(norm(SCRATCH_ROOT).toLowerCase() + '\\')
  if (!inRoot || inScratch || /(^|\\)\.\.(\\|$)/.test(raw)) {
    return { track, adopted: null, reason: `fase 0 meldte worktree ${raw}, som ikke ligger under ${WORKTREES_ROOT} - sporet startes ikke (fail-closed, #7587)` }
  }
  return { track: { ...track, worktree: raw }, adopted: raw, reason: null }
}

function admitReadyTracks(candidates, setupAnswer) {
  const readyByBranch = new Map()
  for (const lane of (setupAnswer && setupAnswer.lanes) || []) readyByBranch.set(lane.branch, lane)
  const ready = []
  const notReady = []
  for (const candidate of candidates) {
    const laneInfo = readyByBranch.get(candidate.branch)
    const adoption = adoptLaneWorktree(candidate, laneInfo)
    if (adoption.reason) {
      notReady.push({ ...candidate, reason: adoption.reason })
      continue
    }
    const track = adoption.track
    if (adoption.adopted) log(`#${track.issue} ${track.branch}: genbruger eksisterende worktree ${adoption.adopted} (#7587).`)
    if (!laneInfo || laneInfo.ready !== true) {
      notReady.push({ ...track, reason: (laneInfo && laneInfo.note) || 'worktree eller brief mangler efter opsaetning' })
      continue
    }
    // Resume-beskyttelse: lane-poolens raekkefoelge er ikke deterministisk, saa
    // en genstart med resumeFromRunId kan ramme et spor der allerede er bygget.
    // En aaben PR er det billigste bevis paa at sporet er koert.
    const openPr = String((laneInfo && laneInfo.openPr) || '').trim()
    const hasOpenPr = openPr !== '' && !/^(ingen|none|nej|-)$/i.test(openPr)
    if (hasOpenPr && !allowExistingPr) {
      notReady.push({ ...track, reason: `existing-pr (${openPr}) - sporet har allerede en aaben PR. Send args.allowExistingPr = true for at koere det alligevel.` })
      continue
    }
    ready.push(track)
  }
  return { ready, skipped: notReady }
}

const admitted = admitReadyTracks(tracks, setup)
const skipped = admitted.skipped
const queue = admitted.ready
for (const s of skipped) log(`SPRINGER OVER #${s.issue} ${s.branch}: ${s.reason}`)
if (setup.problems && setup.problems.length) {
  for (const p of setup.problems) log(`fase 0: ${p}`)
}
if (queue.length === 0) {
  log('Ingen spor er klar. Boelgen stopper her - ryd op og undersoeg fase 0-problemerne.')
}

// --- Laner ------------------------------------------------------------------
// Lane-pool (natboelgen 2-3/9): hver lane traekker naeste spor fra koen saa
// snart den er fri. Chunk-barrierer efterlod tomme slots hele natten; poolen
// holder alle laner fyldt. results samles undervejs, saa et doedt spor kun
// koster sin egen lane.
phase('Laner')
const results = []
// #5562: alle laner starter, ogsaa hvis koeen er kortere - en ledig lane
// tager spor fra rullende optag (planIdleLane) i stedet for at lukke.
const laneCount = lanes

// Maaler branchen naar et spor-vindue er udloebet. Returnerer altid et objekt;
// en probe der selv fejler eller tier giver den konservative dom (frys).
async function probeBranch(track, elapsedMinutes) {
  const probe = await withTimeout(
    agent(probePrompt(track, elapsedMinutes), {
      label: `frys-probe #${track.issue}`,
      phase: 'Laner',
      model: 'sonnet',
      schema: PROBE_SCHEMA,
    }),
    WAVE_FREEZE.PROBE_TIMEOUT_MINUTES * 60 * 1000,
    `frys-probe #${track.issue}`,
  )
  if (!probe || probe === TIMED_OUT) {
    return {
      probeOk: false,
      verdict: 'frozen',
      reason: 'probe-svarede-ikke',
      extendMinutes: 0,
      stopsWave: true,
      lastCommitAgeMinutes: null,
      dirty: null,
      unpushed: null,
    }
  }
  const age = Number(probe.lastCommitAgeMinutes)
  const probeOk = probe.ok === true && Number.isFinite(age) && age >= 0
  // Proben har allerede koert scripts/wave-freeze.mjs; stoler vi paa dens svar,
  // bruger vi det. Kunne den ikke koere CLI'en, regner vi selv paa de raa tal
  // med den spejlede classifyStall - samme regel, samme tal.
  const trusted = probeOk && (probe.verdict === 'frozen' || probe.verdict === 'extend' || probe.verdict === 'hard-cap')
  const decision = trusted
    ? {
        verdict: probe.verdict,
        reason: probe.reason || probe.verdict,
        extendMinutes: Number(probe.extendMinutes) || 0,
        stopsWave: probe.verdict === 'frozen',
      }
    : classifyStall({ probeOk, lastCommitAgeMinutes: probeOk ? age : null, elapsedMinutes })
  // Det haarde loft er ORKESTRATORENS, ikke probe-agentens: klem enhver
  // forlaengelse mod den resterende tid, uanset hvad proben foreslog. Uden det
  // kunne et forkert --elapsed-minutes i probens kald sende sporet forbi 180 min.
  if (decision.verdict === 'extend') {
    const remaining = WAVE_FREEZE.TRACK_HARD_CAP_MINUTES - elapsedMinutes
    if (remaining <= 0) {
      decision.verdict = 'hard-cap'
      decision.reason = 'hard-cap-reached'
      decision.extendMinutes = 0
      decision.stopsWave = false
    } else {
      decision.extendMinutes = Math.min(decision.extendMinutes, remaining)
    }
  }
  // En "extend" uden brugbart minuttal ville give et 0-ms vindue og dermed en
  // probe-storm. Fald tilbage paa bunden i stedet (men aldrig over loftet).
  if (decision.verdict === 'extend' && !(decision.extendMinutes > 0)) {
    decision.extendMinutes = Math.min(
      WAVE_FREEZE.MIN_EXTENSION_MINUTES,
      WAVE_FREEZE.TRACK_HARD_CAP_MINUTES - elapsedMinutes,
    )
  }
  return {
    ...decision,
    probeOk,
    lastCommitAgeMinutes: probeOk ? age : null,
    dirty: probe.dirty === true,
    // -1 = kunne ikke maales. Coercer man den til 0, ser en branch uden
    // upstream - hvor ALT ligger lokalt - ud som fuldt pushet. Bemaerk at
    // null/'' skal fanges eksplicit: Number(null) er 0, ikke NaN.
    unpushed: (probe.unpushed === null || probe.unpushed === undefined || probe.unpushed === ''
      || !Number.isFinite(Number(probe.unpushed)))
      ? -1
      : Number(probe.unpushed),
    note: probe.note || '',
  }
}

// Redder ucommittet arbejde ud af et stoppet spor, saa worktreet aldrig
// efterlades dirty (#5178, punkt 3 i headeren).
async function gracefulStop(track, probe) {
  if (!needsGracefulStop(probe)) {
    const note = probe && probe.verdict === 'hard-cap'
      ? 'sprunget over ved hard-cap: agenten er ikke afbrudt og kan stadig skrive i worktreet, og to agenter samme sted ville slaas om index.lock. Worktreet er IKKE verificeret rent - tjek det med scripts/worker-status.ps1.'
      : 'worktreet var rent og pushet'
    return { skipped: true, note }
  }
  const stop = await withTimeout(
    agent(stopPrompt(track, probe.verdict), {
      label: `graceful stop #${track.issue}`,
      phase: 'Laner',
      model: 'sonnet',
      schema: STOP_SCHEMA,
    }),
    WAVE_FREEZE.STOP_TIMEOUT_MINUTES * 60 * 1000,
    `graceful stop #${track.issue}`,
  )
  if (!stop || stop === TIMED_OUT) {
    // `unknown` skelner "vi ved det ikke" fra "der var intet at gemme": en
    // stop-agent i et rent worktree svarer med rette committed:false, og det
    // maa ikke ende som en advarsel om ucommittet arbejde.
    return { skipped: false, unknown: true, committed: false, pushed: false, note: 'stop-agenten svarede ikke - TJEK WORKTREET I HAANDEN' }
  }
  return { skipped: false, ...stop }
}

// #5220: undersoegelsesspor bygger intet og har maaske slet ingen commits at
// maale branch-frys paa - derfor bruger det IKKE frys-probe-extend-maskinen
// fra build-spor (probeBranch/gracefulStop) og faar heller ikke et review-
// eller fix-trin (der er ingen kode-diff at reviewe). Fast vindue paa
// INVESTIGATE_TIMEOUT_MINUTES, ingen forlaengelse. investigateBlok() (i
// laneBrief) skriver den tvungne dom ind i selve briefen.
async function runInvestigateTrack(track) {
  const label = `#${track.issue} ${track.branch}`
  const row = { issue: track.issue, branch: track.branch, model: track.model, effort: track.effort, tier: track.tier, kind: 'investigate' }
  const build = await withTimeout(
    agent(laneBrief(track), { label, phase: 'Laner', model: track.model, effort: track.effort }),
    WAVE_FREEZE.INVESTIGATE_TIMEOUT_MINUTES * 60 * 1000,
    label,
  )
  if (build === TIMED_OUT || build === null) {
    // Eget statusnavn (ikke 'timeout'): den generelle 'timeout'-status
    // betyder specifikt "haardt loft naaet med en LEVENDE branch" for
    // byggespor, og dens log-tekst refererer branch-alder - meningsloest for
    // et undersoegelsesspor, der maaske aldrig commiter noget.
    row.status = 'investigate-timeout'
    row.note = `Undersoegelsesspor svarede ikke inden det faste vindue paa ${WAVE_FREEZE.INVESTIGATE_TIMEOUT_MINUTES} min (ingen forlaengelse - #5220). Ingen dom modtaget.`
    return row
  }
  const reportText = String(build)
  const verdict = extractInvestigateVerdict(reportText)
  row.report = reportText.slice(0, 4000)
  // #8233: PR-URL'en kan staa efter de 4000 tegn - find den i hele rapporten.
  row.pr = findDeliveredPr({ report: reportText }) || 'ingen'
  if (verdict) {
    row.status = 'undersoegt'
    row.verdict = verdict
  } else {
    // CodeRabbit (denne PR): den tvungne aflevering staar i briefen, men et
    // spor kan stadig svare uden for kontrakten (fx "ved ikke", eller begge
    // domme paa een gang). Det maa ALDRIG stille tolkes som en gyldig
    // undersoegelse - meld det tydeligt op i stedet.
    row.status = 'undersoegt-ufuldstaendig'
    row.note = 'Slutrapporten indeholder ikke praecis EEN af de to tvungne domme ("bekraeftet + fix-plan" / "afvist + bevis-test", #5220) - kraev en ny dom fra sporet foer det lukkes.'
  }
  return row
}

async function runTrack(track, trackTimeoutMinutes) {
  if (track.kind === 'investigate') return runInvestigateTrack(track)

  const label = `#${track.issue} ${track.branch}`
  const row = { issue: track.issue, branch: track.branch, model: track.model, effort: track.effort, tier: track.tier }

  // A waiting-window expiry keeps the same writer alive. Only a settled API
  // failure can start one recovery in the same worktree, within the same cap.
  const startedMinute = clock.minute
  let resumes = 0
  let settledBuildOutcome = null
  function startBuild() {
    settledBuildOutcome = null
    const recordOutcome = (outcome) => { settledBuildOutcome = outcome; return outcome }
    const promise = Promise.resolve().then(() => resumes === 0
      ? agent(laneBrief(track), { label, phase: 'Laner', model: track.model, effort: track.effort })
      : agent(recoveryBrief(track, row.recovery.reason), { label: `${label} (recovery 1/1)`, phase: 'Laner', model: track.model, effort: track.effort }))
    return promise.then(
      value => recordOutcome({ settled: true, value, error: null }),
      error => recordOutcome({ settled: true, value: null, error, terminalConfirmed: error && error.terminalConfirmed === true }),
    )
  }
  let buildPromise = startBuild()
  let elapsedMinutes = 0
  let waitMinutes = trackTimeoutMinutes
  let build = TIMED_OUT
  let stopProbe = null

  for (;;) {
    const outcome = await withTimeout(buildPromise, waitMinutes * 60 * 1000, label)
    if (outcome !== TIMED_OUT) {
      const failure = classifyBuildRecoveryFailure(outcome)
      if (failure) {
        elapsedMinutes = Math.max(elapsedMinutes, clock.minute - startedMinute + 1)
        const remaining = WAVE_FREEZE.TRACK_HARD_CAP_MINUTES - elapsedMinutes
        if (resumes === 0 && remaining > 0) {
          row.recovery = { attempts: 1, reason: failure.reason, terminalEvidence: failure.terminalEvidence, outcome: 'resuming', worktree: track.worktree }
          log(`${label}: ${failure.reason}; tidligere agent terminal (${failure.terminalEvidence}). Genoptager 1/1 i SAMME worktree ${track.worktree}; normalt review bevares.`)
          resumes = 1
          waitMinutes = Math.min(trackTimeoutMinutes, remaining)
          buildPromise = startBuild()
          continue
        }
        row.status = 'fejl'
        row.note = resumes === 1 ? 'Genoptagelse 1/1 fejlede; ingen tredje writer. Arbejdet er bevaret.' : 'Terminal API-fejl ved det haarde loft; ingen genoptagelse.'
        row.recovery = { ...(row.recovery || {}), attempts: resumes, reason: failure.reason, terminalEvidence: failure.terminalEvidence,
          outcome: resumes === 1 ? 'exhausted' : 'budget-exhausted', worktree: track.worktree, review: 'ikke gennemfoert' }
        log(`${label}: ${row.note}`)
        return row
      }
      if (outcome.error !== null) {
        row.status = 'fejl'
        row.note = String((outcome.error && outcome.error.message) || outcome.error)
        if (row.recovery) row.recovery.outcome = 'failed'
        return row
      }
      build = outcome.value
      if (row.recovery) {
        row.recovery.outcome = build === null ? 'no-response' : 'completed'
        log(`${label}: genoptagelse 1/1 afsluttet; ${build === null ? 'intet svar' : 'fortsaetter til normalt review'}.`)
      }
      break
    }
    build = TIMED_OUT
    elapsedMinutes += waitMinutes

    // Proben koster ogsaa tid (op til PROBE_TIMEOUT_MINUTES), og uden Date.now()
    // kan scriptet ikke maale hvor laenge den faktisk tog. Vi bogfoerer derfor
    // dens OEVRE graense FOER kaldet, saa baade probens egen beregning og
    // klemningen mod loftet regner paa et tal der aldrig er for lavt. Summen af
    // vinduer alene ville underdrive alderen med 5 min pr. runde, og et spor
    // kunne saa ligge en time over det "absolutte" loft. Prisen er at et spor
    // kan rammes af loftet lidt foer 180 min i vaeggur - den rigtige side at
    // tage fejl paa, naar loftet er defineret som absolut.
    elapsedMinutes += WAVE_FREEZE.PROBE_TIMEOUT_MINUTES
    const probe = await probeBranch(track, elapsedMinutes)
    // A terminal result arriving during the probe takes precedence over a
    // pre-cap freeze snapshot. Never extend an unfinished builder at the cap.
    if (probe.verdict !== 'extend' && settledBuildOutcome !== null
      && elapsedMinutes < WAVE_FREEZE.TRACK_HARD_CAP_MINUTES) continue
    const ageText = probe.lastCommitAgeMinutes === null ? 'ukendt' : `${Math.round(probe.lastCommitAgeMinutes)} min siden`
    if (probe.verdict === 'extend') {
      waitMinutes = probe.extendMinutes
      log(`${label}: branchen lever (seneste commit ${ageText}) efter ${elapsedMinutes} min - forlaenger med ${waitMinutes} min (loft ${WAVE_FREEZE.TRACK_HARD_CAP_MINUTES} min).`)
      continue
    }
    stopProbe = probe
    break
  }

  if (stopProbe) {
    const ageText = stopProbe.lastCommitAgeMinutes === null ? 'kunne ikke maales' : `${Math.round(stopProbe.lastCommitAgeMinutes)} min siden seneste commit`
    row.status = stopProbe.stopsWave ? 'frys' : 'timeout'
    row.freeze = { verdict: stopProbe.verdict, reason: stopProbe.reason, lastCommitAgeMinutes: stopProbe.lastCommitAgeMinutes, dirty: stopProbe.dirty, unpushed: stopProbe.unpushed }
    row.note = stopProbe.stopsWave
      ? `FRYS efter ${elapsedMinutes} min (${stopProbe.reason}, ${ageText}). Worktreet: ${track.worktree}. Genoptag i SAMME worktree - reset aldrig.`
      : `Haardt loft paa ${WAVE_FREEZE.TRACK_HARD_CAP_MINUTES} min naaet med en LEVENDE branch (${ageText}) - ikke et frys. Boelgen venter ikke laengere, men agenten er ikke afbrudt og kan stadig skrive i ${track.worktree}, saa ingen stop-agent er sendt ind. Tjek worktreet selv (scripts/worker-status.ps1) - det er IKKE verificeret rent.`
    row.gracefulStop = await gracefulStop(track, stopProbe)
    return row
  }

  if (build === null) {
    row.status = 'doed'
    row.note = `Agenten stoppede uden svar. Worktreet staar urort: ${track.worktree}.`
    // Ogsaa her kan der ligge ucommittet arbejde - tilstanden er ukendt, saa
    // stop-agenten koeres (needsGracefulStop giver true paa probeOk=false).
    row.gracefulStop = await gracefulStop(track, { probeOk: false, verdict: 'doed' })
    return row
  }
  row.status = 'bygget'
  row.report = String(build).slice(0, 4000)
  // #8233: lanens egen PR-URL, hvis reviewet ikke naar at melde en.
  row.pr = findDeliveredPr({ report: String(build) }) || 'ingen'

  // Reviewer har sit eget, kortere vindue og faar praecis EET gen-spawn
  // (#5178, punkt 3 i issuet). Tavshed er her billig at teste igen.
  let review = null
  for (let attempt = 1; attempt <= WAVE_FREEZE.REVIEW_MAX_ATTEMPTS; attempt += 1) {
    const plan = planReviewAttempt(attempt)
    const answer = await withTimeout(
      // #5567: reviewer paa opus, sat eksplicit (22-23/9: sonnet-reviewere gav
      // et forkert BLOKERENDE og godkendte to PR'er der ikke virkede).
      agent(reviewPrompt(track, attempt), {
        label: attempt > 1 ? `review ${label} (gen-spawn)` : `review ${label}`,
        phase: 'Review',
        model: 'opus',
        schema: REVIEW_SCHEMA,
      }),
      plan.timeoutMinutes * 60 * 1000,
      `review ${label}`,
    )
    if (answer && answer !== TIMED_OUT) {
      review = answer
      row.reviewAttempts = attempt
      break
    }
    if (plan.final) {
      row.reviewAttempts = attempt
      break
    }
    log(`Reviewer paa ${label} svarede ikke inden ${plan.timeoutMinutes} min - gen-spawner EEN gang (#5178).`)
  }
  if (!review) {
    row.review = 'ikke gennemfoert'
    if (row.recovery) row.recovery.review = row.review
    row.note = `Reviewer svarede ikke i ${WAVE_FREEZE.REVIEW_MAX_ATTEMPTS} forsoeg - PR'en skal menneske-reviewes foer merge.`
    return row
  }
  // #5567: skema-bevisreglen haandhaeves i KODE, ikke kun i prompten. Et
  // blokerende data-/skema-fund uden opslag bliver en bemaerkning; er intet
  // blokerende tilbage, bliver dommen BEMAERKNINGER og ret-trinnet springes over.
  const evidence = applySchemaEvidenceRule(review)
  if (evidence.downgraded.length > 0) {
    review = evidence.review
    row.reviewDowngraded = evidence.downgraded.map((f) => ({ file: f.file || '', what: f.what, note: f.note }))
    for (const f of evidence.downgraded) log(`Reviewer-fund nedgraderet paa ${label}: ${f.file ? f.file + ': ' : ''}${f.what} - ${f.note}`)
  }
  row.review = review.verdict
  if (row.recovery) row.recovery.review = row.review
  row.reviewSummary = review.summary
  row.pr = findDeliveredPr({ pr: review.pr }) || row.pr
  // #7587: en ikke-blokerende dom bliver til Claude-markoeren paa PR'en, saa
  // review-gate ikke staar roed paa en klar PR. BLOKERENDE skriver intet; efter
  // et ret-trin skal det nye commit reviewes igen.
  row.claudeMarker = await postClaudeMarkerNow(review, label)

  if (review.verdict === 'BLOKERENDE') {
    log(`BLOKERENDE fund paa ${label} - starter ret-trin i samme worktree.`)
    const fix = await withTimeout(
      agent(fixPrompt(track, review), { label: `ret ${label}`, phase: 'Review', model: track.model, effort: track.effort }),
      FIX_TIMEOUT_MS,
      `ret ${label}`,
    )
    row.fix = (fix === TIMED_OUT || fix === null) ? 'ikke gennemfoert' : String(fix).slice(0, 2000)
    row.status = row.fix === 'ikke gennemfoert' ? 'rettelse-mangler' : 'rettet'
  }
  return row
}

// Saettes ved foerste bekraeftede frys. Se punkt 1 i scriptets header: en
// frossen agent holder sin plads i samtidigheds-loftet, saa boelgen ville
// fortsaette med usynligt reduceret kapacitet. I stedet stopper vi og
// rapporterer resten til relancering i en ny, ren boelge.
let stoppedByFreeze = null

// --- Hale-tomgang (#5562) ----------------------------------------------------
// Workflow-scripts har ingen Date.now(). Et monotont minut-ur er derfor et
// selv-genplanlagt setTimeout - samme primitive som withTimeout. Det ryddes
// (finally herunder) foer scriptet returnerer, saa det aldrig holder det i live.
const clock = { minute: 0, timer: null }
function startMinuteClock() {
  const tick = () => {
    clock.minute += 1
    clock.timer = setTimeout(tick, 60 * 1000)
  }
  clock.timer = setTimeout(tick, 60 * 1000)
}
function stopMinuteClock() {
  if (clock.timer !== null) clearTimeout(clock.timer)
  clock.timer = null
}

// --- Rullende optag (#5562) --------------------------------------------------
// Alle spor boelgen kender (start + optagne): oprydningen faar dem alle, og et
// optaget spor maa ikke koere en branch der allerede er koert i boelgen.
const allTracks = tracks.slice()
const knownBranches = new Set(tracks.map((t) => t.branch))
const intervals = []
// #5602: ALLE branches der har frigivet ejerskab i boelgen, sendt med hvert
// tjek og hver intake (--finished er idempotent). Et tjek der paastaar at have
// koert uden at have gjort det, kan saa ikke tabe en frigivelse.
const finishedInWave = []
let busyLanes = 0
let intakeEmpty = false
let intakeBroken = false
let intakeRuns = 0
// #5602: billige tjek, tomme tjek i traek, og laner der stoppede sig selv.
let intakeChecks = 0
let emptyStreak = 0
const selfStoppedLanes = []
// Levende laner (ikke returneret fra laneWorker). idleLanes = livingLanes -
// busyLanes; den sidste ledige lane stopper aldrig sig selv (planIdleLane).
let livingLanes = lanes
let intakeInFlight = null
let pollTimer = null
let pollWaiters = []

// Vaekker ventende laner (nyt spor i koen, et spor blev faerdigt, frys) og
// rydder poll-timeren, saa den heller ikke holder scriptet i live.
function wakeIdleLanes() {
  if (pollTimer !== null) clearTimeout(pollTimer)
  pollTimer = null
  const waiters = pollWaiters
  pollWaiters = []
  for (const resolve of waiters) resolve()
}

// EEN delt timer for alle ventende laner: naar den udloeber, maa naeste ledige
// lane proeve intake igen. #5602: pausen vokser med antallet af tomme tjek i
// traek (intakeBackoffMinutes) i stedet for et fast interval.
function waitForIntakePoll() {
  return new Promise((resolve) => {
    pollWaiters.push(resolve)
    if (pollTimer === null) {
      pollTimer = setTimeout(() => {
        pollTimer = null
        intakeEmpty = false
        wakeIdleLanes()
      }, intakeBackoffMinutes(emptyStreak) * 60 * 1000)
    }
  })
}

// #5602: et tomt (eller fejlet) tjek. Taelleren styrer baade pausen og
// selv-stoppet i planIdleLane().
function noteEmptyIntake(label) {
  intakeEmpty = true
  emptyStreak += 1
  if (emptyStreak >= WAVE_FREEZE.INTAKE_MAX_EMPTY_CHECKS) {
    log(`${label}: koeen er tom for ${emptyStreak}. gang i traek - ledige laner stopper sig selv (loft ${WAVE_FREEZE.INTAKE_MAX_EMPTY_CHECKS}), paa naer den sidste, der tjekker hvert ${intakeBackoffMinutes(emptyStreak)}. min, saa laenge et spor koerer.`)
  } else {
    log(`${label}: koeen er tom (${emptyStreak}. gang i traek) - naeste tjek om ${intakeBackoffMinutes(emptyStreak)} min, hvis andre laner stadig koerer.`)
  }
}

// #6058: intake-agenterne koerer som vaerktoejs-begraensede agent-typer fra
// .claude/agents/. Kender registret ikke typen (fx en session startet foer
// filen fandtes - registret laeses ved session-start), saa koeres kaldet uden
// typen i stedet for at slaa optaget fra; prompt-vaernet (subStepScopeLines)
// gaelder stadig.
async function agentWithType(prompt, opts) {
  try {
    return await agent(prompt, opts)
  } catch (err) {
    const msg = String((err && err.message) || err)
    if (!opts.agentType || !/not found/i.test(msg)) throw err
    log(`${opts.label}: agent-typen '${opts.agentType}' findes ikke i denne session - koerer uden (kun prompt-vaern).`)
    const rest = { ...opts }
    delete rest.agentType
    return agent(prompt, rest)
  }
}

// #5602: det billige tjek (minimal prompt; #6058: sonnet + agentType
// 'wave-intake-check' uden Read/Edit/Write). Det flytter intet, saa et
// tjek der ikke svarer eller fejler, er bare et tomt tjek; finishedInWave
// sendes med igen naeste gang.
async function runIntakeCheck(finished) {
  intakeChecks += 1
  const label = `intake-tjek ${intakeChecks}`
  let check = null
  try {
    check = await withTimeout(
      agentWithType(intakeCheckPrompt(setup.waveId, finished), { label, phase: 'Laner', model: 'sonnet', effort: 'low', agentType: 'wave-intake-check', schema: INTAKE_CHECK_SCHEMA }),
      WAVE_FREEZE.INTAKE_CHECK_TIMEOUT_MINUTES * 60 * 1000,
      label,
    )
  } catch (err) {
    check = null
    log(`${label}: ${String((err && err.message) || err)}`)
  }
  const pending = check && check !== TIMED_OUT && check.ok === true ? Number(check.pending) : NaN
  const answered = Number.isFinite(pending) && pending >= 0
  if (!answered && check && check !== TIMED_OUT && check.problem) log(`${label}: ${check.problem}`)
  return { label, answered, pending: answered ? pending : 0 }
}

// #7587 punkt 4: koeres af lanen lige efter et spor med releasesOwnership().
// Fejler den eller svarer den ikke, frigives sporet stadig ved naeste
// intake-tjek (finishedInWave sendes altid med) - den er en genvej, ikke den
// eneste vej. Uden rullende optag er den den ENESTE frigivelse foer oprydning.
let releasesRun = 0
const releasedNow = []
async function releaseOwnershipNow(branch) {
  releasesRun += 1
  const label = `frigiv ${branch}`
  let answer = null
  try {
    answer = await withTimeout(
      agentWithType(releasePrompt(setup.waveId, finishedInWave.slice()), { label, phase: 'Laner', model: 'sonnet', effort: 'low', agentType: 'wave-release', schema: RELEASE_SCHEMA }),
      WAVE_FREEZE.INTAKE_CHECK_TIMEOUT_MINUTES * 60 * 1000,
      label,
    )
  } catch (err) {
    answer = null
    log(`${label}: ${String((err && err.message) || err)}`)
  }
  const ok = Boolean(answer && answer !== TIMED_OUT && answer.ok === true)
  if (ok) {
    releasedNow.push(branch)
    log(`Ejerskab frigivet straks for ${branch} (#7587) - merge-koeen kan tage sporet nu.`)
  } else {
    log(`${label}: straks-frigivelsen lykkedes ikke${answer && answer !== TIMED_OUT && answer.problem ? ` (${answer.problem})` : ''} - frigives ved naeste intake-tjek eller oprydningen.`)
  }
  return ok
}

// #7587: koeres af runTrack efter reviewet. Fejler trinnet eller svarer det
// ikke, staar markoeren bare ikke paa PR'en (review-gate forbliver roed som
// foer) - loggen viser kommandoen der skal koeres i haanden.
let markersPosted = 0
async function postClaudeMarkerNow(review, label) {
  const plan = planClaudeMarker(review)
  if (!plan.post) {
    log(`${label}: ingen Claude-review-markoer (${plan.reason}).`)
    return `ikke skrevet: ${plan.reason}`
  }
  const stepLabel = `markoer ${label}`
  let answer = null
  try {
    answer = await withTimeout(
      agentWithType(markerPrompt(plan), { label: stepLabel, phase: 'Review', model: 'sonnet', effort: 'low', agentType: 'wave-marker', schema: MARKER_SCHEMA }),
      WAVE_FREEZE.INTAKE_CHECK_TIMEOUT_MINUTES * 60 * 1000,
      stepLabel,
    )
  } catch (err) {
    answer = null
    log(`${stepLabel}: ${String((err && err.message) || err)}`)
  }
  if (answer && answer !== TIMED_OUT && answer.ok === true && answer.posted === true) {
    markersPosted += 1
    log(`Claude-review-markoer (${plan.verdict}) skrevet paa PR #${plan.pr} for ${plan.headSha.slice(0, 7)} (#7587).`)
    return `skrevet: ${plan.verdict} @ ${plan.headSha.slice(0, 7)}`
  }
  const why = answer === TIMED_OUT ? 'timeout' : (answer && answer.problem) || 'intet svar'
  // #7658 (Codex P2): kommandoen i haanden binder til det reviewede commit; er HEAD flyttet, skal der reviewes igen.
  const manual = /HEAD flyttet/i.test(String(why))
    ? 'HEAD er flyttet siden reviewet - review det nye commit, foer en markoer skrives'
    : `I haanden: node scripts/review-gate.mjs post-claude-review --pr ${plan.pr} --verdict ${plan.verdict} --expect-sha ${plan.headSha}`
  log(`${stepLabel}: markoeren blev ikke skrevet (${why}). ${manual}`)
  return `ikke skrevet: ${why}`
}

async function runIntake() {
  const finished = finishedInWave.slice()
  const check = await runIntakeCheck(finished)
  if (check.answered && check.pending === 0) {
    noteEmptyIntake(check.label)
    return
  }
  // CodeRabbit (#5602): et tjek der fejlede eller ikke svarede, er IKKE en tom
  // koe - ellers kunne fem forbigaaende fejl stoppe laner med spor i koeen.
  if (!check.answered) log(`${check.label} gav intet brugbart svar - koerer den fulde intake i stedet.`)
  // Koeen har spor: den fulde intake-agent (optag + worktrees + briefs).
  // --finished sendes igen - det er idempotent.
  intakeRuns += 1
  const label = `intake ${intakeRuns}`
  let answer = null
  try {
    answer = await withTimeout(
      agentWithType(intakePrompt(setup.waveId, finished), { label, phase: 'Laner', model: 'sonnet', agentType: 'wave-setup', schema: INTAKE_SCHEMA }),
      WAVE_FREEZE.INTAKE_TIMEOUT_MINUTES * 60 * 1000,
      label,
    )
  } catch (err) {
    answer = null
    log(`${label}: ${String((err && err.message) || err)}`)
  }
  if (!answer || answer === TIMED_OUT) {
    // Kommandoen kan have flyttet spor ind i markoeren uden at vi fik dem at
    // vide. De rapporteres af oprydningen (markerTracks); optaget slaas fra, saa
    // der ikke startes endnu en intake oven i en der maaske stadig koerer.
    intakeBroken = true
    log(`${label} svarede ikke inden ${WAVE_FREEZE.INTAKE_TIMEOUT_MINUTES} min - rullende optag er slaaet fra resten af boelgen. Spor der naaede ind i markoeren, rapporteres ved oprydningen.`)
    wakeIdleLanes()
    return
  }
  for (const p of answer.problems || []) log(`${label}: ${p}`)
  if (answer.ok !== true) {
    // intake-kommandoen fejlede, saa intet er flyttet. --finished er
    // idempotent og sendes igen naeste gang. #5602: taeller som et tomt tjek.
    noteEmptyIntake(label)
    return
  }
  const taken = []
  const rawTaken = Array.isArray(answer.tracks) ? answer.tracks : []
  for (let i = 0; i < rawTaken.length; i += 1) {
    const raw = rawTaken[i]
    let track = null
    try {
      track = normalizeTrack(raw, i)
    } catch (err) {
      skipped.push({ issue: raw && raw.issue, branch: raw && raw.branch, reason: `optaget, men ugyldigt spor: ${String((err && err.message) || err)}` })
      continue
    }
    if (knownBranches.has(track.branch)) {
      skipped.push({ ...track, reason: 'optaget, men branchen er allerede koert i denne boelge' })
      continue
    }
    knownBranches.add(track.branch)
    for (const line of planLinesFor(track, allTracks.length)) log(`Optag:${line}`)
    allTracks.push(track)
    taken.push(track)
  }
  const intake = admitReadyTracks(taken, answer)
  for (const s of intake.skipped) {
    skipped.push(s)
    log(`SPRINGER OVER (optag) #${s.issue} ${s.branch}: ${s.reason}`)
  }
  const sorted = sortHeavyFirst(intake.ready)
  queue.push(...sorted)
  if (sorted.length === 0) {
    noteEmptyIntake(label)
    return
  }
  intakeEmpty = false
  emptyStreak = 0
  log(`Rullende optag: ${sorted.length} spor optaget (${sorted.map((t) => '#' + t.issue).join(', ')}), tungeste foerst.`)
  wakeIdleLanes()
}

// EEN intake-agent ad gangen: ledige laner der kommer til mens den koerer,
// venter paa samme svar i stedet for at starte deres egen.
function sharedIntake() {
  if (!intakeInFlight) {
    intakeInFlight = runIntake().finally(() => {
      intakeInFlight = null
    })
  }
  return intakeInFlight
}

async function laneWorker(laneIndex) {
  // #5602: finally koerer synkront ved lanens return (samme async-funktion),
  // saa naeste lane der vaagner paa samme signal, ser det rigtige antal
  // ledige laner.
  try {
    for (;;) {
      const decision = planIdleLane({
        queued: queue.length,
        activeLanes: busyLanes,
        stoppedByFreeze: Boolean(stoppedByFreeze),
        intakeEmpty,
        emptyStreak,
        idleLanes: livingLanes - busyLanes,
        intakeEnabled: rollingIntake && !intakeBroken,
      })
      if (decision === 'exit') {
        // #5602: selv-stop - tomme tjek i traek, mens andre laner stadig koerer.
        // Rapporteres, saa en lane der stoppede tidligt, ikke ligner en fejl.
        if (queue.length === 0 && intakeEmpty && busyLanes > 0 && !stoppedByFreeze
          && emptyStreak >= WAVE_FREEZE.INTAKE_MAX_EMPTY_CHECKS) {
          selfStoppedLanes.push({ lane: laneIndex, minute: clock.minute, emptyChecks: emptyStreak })
          log(`Lane ${laneIndex + 1} stopper sig selv efter ${emptyStreak} tomme intake-tjek i traek (${busyLanes} lane(r) koerer stadig et spor).`)
        }
        return
      }
      if (decision === 'wait') {
        await waitForIntakePoll()
        continue
      }
      if (decision === 'intake') {
        await sharedIntake()
        continue
      }
      const track = queue.shift()
      if (!track) continue
      busyLanes += 1
      const interval = { lane: laneIndex, issue: track.issue, start: clock.minute, end: null, closed: false }
      intervals.push(interval)
      let row = null
      try {
        row = await runTrack(track, trackTimeoutMinutes)
      } catch (err) {
        row = {
          issue: track.issue,
          branch: track.branch,
          status: 'fejl',
          note: String((err && err.message) || err),
        }
      } finally {
        busyLanes -= 1
        interval.end = clock.minute
      }
      results.push(row)
      // Kun en beviseligt faerdig agent frigiver sporets ejerskab (#5562).
      // #7587: og det sker STRAKS, ikke foerst ved naeste intake-tjek.
      if (releasesOwnership(row.status)) {
        finishedInWave.push(track.branch)
        row.releasedNow = await releaseOwnershipNow(track.branch)
      }
      // En lane er blevet fri: naeste ledige lane laver et friskt optag.
      // #5602: og pausen/selv-stop-taellingen starter forfra.
      intakeEmpty = false
      emptyStreak = 0
      // KUN 'frys' stopper boelgen. Et 'timeout' er nu et spor der ramte det
      // haarde loft med en LEVENDE branch (#5178) - stort, ikke frossent - og
      // maa ikke koste de oevrige laner deres spor, som det gjorde 11/9.
      if (row.status === 'frys') {
        stoppedByFreeze = { issue: track.issue, branch: track.branch, reason: (row.freeze && row.freeze.reason) || 'ukendt' }
        log(`FRYS bekraeftet paa #${track.issue} ${track.branch} (${stoppedByFreeze.reason}): branchen har staaet stille, og den frosne agent holder stadig sin plads i samtidigheds-loftet.`)
        log('Boelgen stopper her. De resterende spor rapporteres som "unstarted" og skal relanceres i en NY boelge (natboelgen 5-6/9: bolge A koerte reelt paa 2 laner i 2,5 time uden at det kunne ses).')
        wakeIdleLanes()
        return
      }
      if (row.status === 'timeout') {
        log(`#${track.issue} ${track.branch} ramte det haarde loft paa ${WAVE_FREEZE.TRACK_HARD_CAP_MINUTES} min med en levende branch - boelgen venter ikke laengere. Ingen stop-agent sendt ind (to agenter i samme worktree slaas om index.lock); foelg sporet i haanden.`)
        // Lanen er IKKE fri. withTimeout afbryder ikke agenten, saa den
        // gamle agent holder stadig sin plads i samtidigheds-loftet. Trak vi
        // et nyt spor ind her, ville boelgen koere med flere byggeagenter end
        // laner - praecis den oversubscription 4-lane-loftet og semaforen
        // findes for at forhindre. Denne lane lukkes (ogsaa for rullende
        // optag); de oevrige toemmer koen. I hale-maalingen taeller den som
        // optaget til boelgens slut.
        interval.closed = true
        log(`Lane lukket efter #${track.issue}: den gamle agent holder stadig sin plads i samtidigheds-loftet, saa lanen traekker ikke et nyt spor.`)
        wakeIdleLanes()
        return
      }
      // #5220: undersoegelsesspor har sit eget, adskilte timeout-navn (se
      // runInvestigateTrack) - samme lane-lukning, men uden byggesporets
      // "levende branch/haardt loft"-tekst, som ikke giver mening her.
      if (row.status === 'investigate-timeout') {
        log(`#${track.issue} ${track.branch} (undersoegelsesspor) svarede ikke inden det faste ${WAVE_FREEZE.INVESTIGATE_TIMEOUT_MINUTES}-min-vindue (ingen forlaengelse, #5220).`)
        interval.closed = true
        log(`Lane lukket efter #${track.issue}: den gamle agent holder stadig sin plads i samtidigheds-loftet, saa lanen traekker ikke et nyt spor.`)
        wakeIdleLanes()
        return
      }
      wakeIdleLanes()
    }
  } finally {
    livingLanes -= 1
  }
}

let laneEndMinute = 0
startMinuteClock()
try {
  if (queue.length > 0) {
    await parallel(Array.from({ length: laneCount }, (_, laneIndex) => () => laneWorker(laneIndex)))
  }
} finally {
  laneEndMinute = clock.minute
  stopMinuteClock()
  wakeIdleLanes()
}
const tailIdle = tailIdleLaneMinutes({ intervals, lanes: laneCount, endMinute: laneEndMinute })
log(`Hale-tomgang: ${tailIdle.idleLaneMinutes} lane-minutter (${tailIdle.capacityPct} % af kapacitet)`)

// Alt der stadig staar i koen naaede aldrig en lane - enten fordi boelgen
// stoppede paa et frys, eller fordi alle laner faldt fra. Det MAA rapporteres:
// et spor der forsvinder tavst ud af koen ligner et spor der blev koert.
const unstarted = queue.splice(0).map((t) => ({
  issue: t.issue,
  branch: t.branch,
  worktree: t.worktree,
  reason: stoppedByFreeze
    ? `boelgen stoppede paa frys i #${stoppedByFreeze.issue} - relancér dette spor i en ny boelge`
    : 'naaede aldrig en lane - relancér det i en ny boelge',
}))
for (const u of unstarted) log(`IKKE STARTET #${u.issue} ${u.branch}: ${u.reason}`)

// --- Oprydning --------------------------------------------------------------
phase('Oprydning')
const cleanup = await agent(cleanupPrompt(allTracks, cleanupMode, setup.watchPid || 'none', setup.waveId), {
  label: 'oprydning + statusrapport',
  phase: 'Oprydning',
  schema: CLEANUP_SCHEMA,
})

// #5562: spor der stod i koe (enqueue) men aldrig blev optaget, og spor som
// en intake der ikke svarede naaede at flytte ind i markoeren. Ingen af dem maa
// forsvinde tavst (punkt 4 i headeren).
const pendingNeverTaken = cleanup && Array.isArray(cleanup.pendingNeverTaken) ? cleanup.pendingNeverTaken : []
for (const p of pendingNeverTaken) {
  if (!p || !p.branch) continue
  const u = { issue: p.issue, branch: p.branch, worktree: '', reason: 'koeet men aldrig optaget' }
  unstarted.push(u)
  log(`IKKE STARTET #${u.issue} ${u.branch}: ${u.reason}`)
}
const markerTracks = cleanup && Array.isArray(cleanup.markerTracks) ? cleanup.markerTracks : []
for (const m of markerTracks) {
  if (!m || !m.branch || knownBranches.has(m.branch)) continue
  const u = { issue: m.issue, branch: m.branch, worktree: '', reason: 'optaget i markoeren, men intake svarede ikke - sporet blev aldrig startet' }
  unstarted.push(u)
  log(`IKKE STARTET #${u.issue} ${u.branch}: ${u.reason}`)
}

const stopped = results.filter((r) => r.status === 'frys' || r.status === 'timeout' || r.status === 'investigate-timeout' || r.status === 'undersoegt-ufuldstaendig' || r.status === 'doed' || r.status === 'fejl')
log(`Boelge slut: ${results.length} spor koert, ${stopped.length} stoppet, ${results.filter((r) => isNotDelivered(r)).length} not-delivered, ${skipped.length} sprunget over, ${unstarted.length} ikke startet (af ${allTracks.length} kendte, heraf ${allTracks.length - tracks.length} via rullende optag i ${intakeRuns} intake-kald efter ${intakeChecks} billige tjek; ${selfStoppedLanes.length} lane(r) stoppede sig selv).`)
// Et worktree der stadig er dirty efter den graceful stop-agent skal ses af et
// menneske - det er praecis den tilstand boelge 2 den 11/9 efterlod usynligt.
// Fire tilstande der alle skal raabes op, og ingen flere:
//   unknown - stop-agenten svarede ikke, saa worktreet er uafklaret
//   stillDirty - den naaede ikke at faa alt med
//   proben SAA arbejde (dirty, eller upushede/umaalelige commits), men
//     stop-agenten fik ikke committet - fx fordi guarden blokerede. Uden det
//     her ville en blokeret redning se ud som en vellykket.
//   committed uden pushed - arbejdet ligger i en LOKAL commit, lige saa
//     usynligt som et dirty worktree
// Et rent worktree svarer med rette committed:false/pushed:false; det er ikke
// en advarsel, og maa ikke taelle med.
const hadWork = (f) => Boolean(f) && (f.dirty === true
  || f.unpushed === null || f.unpushed === undefined
  || !Number.isFinite(Number(f.unpushed)) || Number(f.unpushed) !== 0)
const stillDirty = results.filter((r) => r.gracefulStop && r.gracefulStop.skipped !== true
  && (r.gracefulStop.unknown === true
    || r.gracefulStop.stillDirty === true
    || (hadWork(r.freeze) && r.gracefulStop.committed !== true)
    || (r.gracefulStop.committed === true && r.gracefulStop.pushed !== true)))
for (const r of stillDirty) {
  log(`ADVARSEL: #${r.issue} ${r.branch} kan stadig have ucommittet ELLER upushet arbejde i worktreet - ${(r.gracefulStop && r.gracefulStop.note) || 'ingen note fra stop-agenten'}. Tjek det i haanden.`)
}
// Hard-cap faar aldrig en stop-agent (den levende lane-agent ejer worktreet),
// saa de spor skal raabes op for sig - ellers forsvinder de i statistikken.
for (const r of results.filter((x) => x.status === 'timeout')) {
  log(`ADVARSEL: #${r.issue} ${r.branch} blev sluppet paa det haarde loft med en levende branch. Worktreet er hverken tjekket eller reddet - se selv efter med scripts/worker-status.ps1.`)
}
for (const r of results.filter((x) => x.status === 'investigate-timeout')) {
  log(`ADVARSEL: #${r.issue} ${r.branch} (undersoegelsesspor) svarede ikke inden ${WAVE_FREEZE.INVESTIGATE_TIMEOUT_MINUTES} min - ingen dom modtaget. Ingen forlaengelse per design (#5220); relancér som et nyt undersoegelsesspor om noedvendigt.`)
}
// #8233: et spor der sluttede uden PR har ikke leveret - heller ikke et
// undersoegelsesspor. Raabes op, saa resultatet ikke kun ligger i scratch.
const notDelivered = results.filter((r) => isNotDelivered(r))
for (const r of notDelivered) {
  log(`ADVARSEL not-delivered: #${r.issue} ${r.branch} (${r.status}) sluttede uden PR - resultatet ligger kun i worktreet/scratch. Faa det committet i en draft-PR, foer sporet regnes som leveret.`)
}
for (const r of results.filter((x) => x.status === 'undersoegt-ufuldstaendig')) {
  log(`ADVARSEL: #${r.issue} ${r.branch} (undersoegelsesspor) leverede IKKE en af de to tvungne domme (#5220) - se r.report i resultatet. Kraev en ny dom, accepter ALDRIG stiltiende.`)
}
if (unstarted.length > 0) {
  log(`RELANCER: ${unstarted.map((u) => '#' + u.issue).join(', ')} i en NY boelge - worktrees og PR'er staar urort.`)
}
if (cleanup && cleanup.activeFileRemoved !== true) {
  log('ADVARSEL: wave-active.json blev IKKE fjernet. Bevar markoeren. Normal release kraever ejerskabsbevis; ved doed ejer bruges wave-policy.mjs recover. Ingen TTL eller manuel sletning.')
}

return {
  lanes: laneCount,
  verifyMax: 2,
  trackTimeoutMinutes,
  trackHardCapMinutes: WAVE_FREEZE.TRACK_HARD_CAP_MINUTES,
  branchStallMinutes: WAVE_FREEZE.BRANCH_STALL_MINUTES,
  cleanup: cleanup || { activeFileRemoved: false, notes: ['oprydnings-agenten svarede ikke'] },
  cleanupMode,
  stoppedByFreeze,
  rollingIntake,
  sharedTouches: sharedPlan,
  intakeRuns,
  intakeChecks,
  selfStoppedLanes,
  // #7587: spor hvis ejerskab blev frigivet straks efter build + review.
  releasesRun,
  releasedNow,
  // #7587: Claude-review-markoerer skrevet af boelgen (pr. spor: row.claudeMarker).
  markersPosted,
  tailIdle,
  dirtyWorktrees: stillDirty.map((r) => ({ issue: r.issue, branch: r.branch, gracefulStop: r.gracefulStop })),
  skipped: skipped.map((s) => ({ issue: s.issue, branch: s.branch, reason: s.reason })),
  stopped: stopped.map((s) => ({ issue: s.issue, branch: s.branch, status: s.status, note: s.note, gracefulStop: s.gracefulStop, recovery: s.recovery })),
  // #8233: spor der sluttede uden PR (status 'not-delivered' i rapporten).
  notDelivered: notDelivered.map((r) => ({ issue: r.issue, branch: r.branch, status: 'not-delivered', trackStatus: r.status, worktree: r.worktree || '', note: 'sporet sluttede uden PR' })),
  unstarted,
  tracks: results,
}
