#!/usr/bin/env node
// PreToolUse-hook (matcher: mcp__ccd_session__start_session|Workflow).
// Referencekrav til design-, UI- og portraetspor (#9289 punkt 7, ejer-ja 8/12).
//
// Blokerer (exit 2 + besked) naar en ny session eller et boelgespor startes med
// en design-/UI-/portraetopgave uden referenceblokken. Selve kontrollen bor i
// scripts/lib/design-references.mjs (samme kontrol i make-wave-brief.mjs).
//
// Fail-open ved alt uventet (ulaeseligt input, ukendt form): en vagt der fejler
// maa aldrig spaerre for legitimt arbejde.
//
// Refs #9289.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkDesignReferences, formatMissing } from '../lib/design-references.mjs';

/** Tekster der skal kontrolleres: [{where, text}]. */
export function textsToCheck(input) {
  const tool = String(input?.tool_name ?? '');
  const ti = input?.tool_input ?? {};
  if (/start_session$/.test(tool)) {
    // Et "offer" eller start af et eksisterende forslag har endnu ingen brief.
    if (!ti.prompt || ti.proposal_id) return [];
    return [{ where: `Sessionen "${ti.title ?? ''}"`, text: [ti.title, ti.prompt, ti.background].filter(Boolean).join('\n') }];
  }
  if (tool === 'Workflow') {
    const tracks = Array.isArray(ti?.args?.tracks) ? ti.args.tracks : [];
    return tracks.map((t) => ({
      where: `Bølgesporet #${t?.issue ?? '?'} "${t?.title ?? ''}"`,
      text: [t?.title, t?.scopeText, t?.brief].filter(Boolean).join('\n'),
    }));
  }
  return [];
}

export function evaluate(input) {
  const problems = [];
  for (const { where, text } of textsToCheck(input)) {
    const r = checkDesignReferences(text);
    if (!r.ok) problems.push(formatMissing(where, r.missing));
  }
  return problems;
}

function main() {
  let input;
  try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return 0; }
  let problems;
  try { problems = evaluate(input); } catch { return 0; }
  if (!problems.length) return 0;
  process.stderr.write(`${problems.join('\n\n')}\n`);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
