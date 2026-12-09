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
    // Et "offer" (kun titel) eller start af et forslag uden ny brief har intet at tjekke;
    // briefen blev tjekket, da forslaget blev lavet. Sendes en brief med proposal_id
    // (offer -> "New session"), tjekkes den.
    if (!ti.prompt) return [];
    return [{ where: `Sessionen "${ti.title ?? ti.proposal_id ?? ''}"`, title: String(ti.title ?? ''), text: [ti.prompt, ti.background].filter(Boolean).join('\n') }];
  }
  if (tool === 'Workflow') {
    // wave.js godtager ogsaa args som et rent array af spor.
    const tracks = Array.isArray(ti?.args) ? ti.args : Array.isArray(ti?.args?.tracks) ? ti.args.tracks : [];
    return tracks.map((t) => ({
      where: `Bølgesporet #${t?.issue ?? '?'} "${t?.title ?? ''}"`,
      title: String(t?.title ?? ''),
      text: [t?.scopeText, t?.brief].filter(Boolean).join('\n'),
    }));
  }
  return [];
}

export function evaluate(input) {
  const problems = [];
  for (const { where, title, text } of textsToCheck(input)) {
    const r = checkDesignReferences(text, { title });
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
