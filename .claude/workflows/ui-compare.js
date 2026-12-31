export const meta = {
  name: 'ui-compare',
  description: 'Read-only: is the new UI worse than today on any point? Finds differences and refutes them.',
  whenToUse: 'Before the owner sees any new or changed UI/UX (docs/design/UI_SAMMENLIGNING.md)',
  phases: [{ title: 'Compare' }, { title: 'Verify' }],
}

const input = typeof args === 'string' ? JSON.parse(args) : args
if (!input?.checkout || !Array.isArray(input.items) || !input.items.length || !input.before || !input.after) {
  throw new Error('ui-compare needs args: { checkout, items: [string], before, after, approved?, pictures? }')
}
if (input.items.length > 4) throw new Error('ui-compare: at most 4 items per run (8 agents). Group them or run twice.')

const RULES = `READ-ONLY. Do not edit, build, run tests, start servers, commit or push. Only read files and use git --no-pager show/grep/log/diff. Keep commands small.
Checkout: ${input.checkout}
TODAY (what players have now): ${input.before}
NEW: ${input.after}
${input.pictures ? `Pictures: ${input.pictures}` : ''}
The product owner's rule: new UI and UX must be the same or better on every single point, never worse.
Already approved by the owner, do NOT report: ${input.approved || 'nothing listed'}
Read docs/design/UI_SAMMENLIGNING.md in the checkout and go through all nine groups of points, on computer (1440 and 1920 px), narrow windows (641-1100 px) and phone (390 px).
Then hold the NEW version up against the design rules (owner 28/12: these checks must always happen): docs/design/TASTE.md section 4 (the yes/no list), docs/design/MOBILE_TASTE.md, docs/design/PAGE_TEMPLATES.md and, for tables, docs/design/TABLE_STANDARD.md. A broken rule is a finding with kind "rule", and evidenceToday quotes the rule. If TASTE has no rule for something that matters here, report it as kind "idea" starting with "TASTE:".
Also look the interaction up in Modern Web Guidance (the only commands you may run beyond reading: npx.cmd -y modern-web-guidance@latest search "<query>" and retrieve "<id>"). List the guides you used in "guides". If it cannot run, write "not run: <reason>" there; never leave it out silently.
Finally answer "experience" honestly: what is clearly better for the player, what is only the same, and what is still missing before it beats the best games in the genre. Do not praise.
If the item is completely new, compare it with the most similar pages in the game and with where the player solves the same task today.
Report only differences you can point to with file:line on both sides. kind: worse, missing (existed today, gone in the new one), rule (the new version breaks a design rule) or idea (never existed, but similar pages have it).
If you find nothing on a group of points, say so in "checked". Never report a picture as proof that code works.`

const FINDINGS = {
  type: 'object', required: ['checked', 'findings', 'guides', 'experience'],
  properties: {
    checked: { type: 'array', items: { type: 'string' } },
    guides: { type: 'array', minItems: 1, items: { type: 'string' } },
    experience: {
      type: 'object', required: ['clearlyBetter', 'same', 'missingForWorldClass'],
      properties: {
        clearlyBetter: { type: 'array', items: { type: 'string' } },
        same: { type: 'array', items: { type: 'string' } },
        missingForWorldClass: { type: 'array', items: { type: 'string' } },
      },
    },
    findings: { type: 'array', items: {
      type: 'object', required: ['id', 'kind', 'device', 'what', 'evidenceToday', 'evidenceNew', 'playerImpact'],
      properties: {
        id: { type: 'string' }, kind: { enum: ['worse', 'missing', 'rule', 'idea'] }, device: { enum: ['computer', 'phone', 'both'] },
        what: { type: 'string' }, evidenceToday: { type: 'string' }, evidenceNew: { type: 'string' }, playerImpact: { type: 'string' },
      },
    } },
  },
}
const VERDICTS = {
  type: 'object', required: ['verdicts'],
  properties: { verdicts: { type: 'array', items: {
    type: 'object', required: ['id', 'verdict', 'reason'],
    properties: { id: { type: 'string' }, verdict: { enum: ['confirmed', 'refuted', 'unsure'] }, reason: { type: 'string' } },
  } } },
}

const results = await pipeline(
  input.items,
  (item, _, i) => agent(`${RULES}\n\nYour item: ${item}`, { label: `compare:${i + 1}`, phase: 'Compare', schema: FINDINGS }),
  async (found, item, i) => {
    if (!found) return { item, failed: 'compare' }
    if (!found.findings.length) return { ...found, item }
    const judged = await agent(
      `${RULES}\n\nItem: ${item}\nAnother reader claims the differences below. Try to refute each by reading the code yourself. Say confirmed only if you see both sides in the code and a player would notice. Return exactly one verdict per id.\n${JSON.stringify(found.findings)}`,
      { label: `verify:${i + 1}`, phase: 'Verify', schema: VERDICTS },
    )
    const byId = new Map((judged?.verdicts ?? []).map((v) => [v.id, v]))
    // Et fund uden dom er ikke afvist: det er ukontrolleret.
    const findings = found.findings.map((f) => ({ ...f, verdict: byId.get(f.id)?.verdict ?? 'unverified', reason: byId.get(f.id)?.reason ?? '' }))
    return { ...found, item, findings }
  },
)

// Et spor, der døde, må aldrig ligne "intet fundet".
const report = results.map((r, i) => r ?? { item: input.items[i], failed: 'agent' })
const failed = report.filter((r) => r.failed)
if (failed.length) log(`IKKE KONTROLLERET: ${failed.map((r) => r.item).join('; ')}`)
const open = report.flatMap((r) => (r.findings ?? []).filter((f) => f.kind !== 'idea' && f.verdict !== 'refuted'))
return { complete: failed.length === 0, mustFixOrAskOwner: open.length, report }
