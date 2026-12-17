// #6584 · Tekster om Pro og Founder, som Play-appen ikke viser (ejer 16/12). Ingen nye tekster:
// et afsnit skjules helt, eller sætningen om Pro udgår af en tekst, der ellers handler om spillet.
// Rene funktioner uden imports, så patch note-filerne kan mærkes i build med samme regel.

/** Afsnit og spørgsmål på Hjælp, der kun handler om Pro eller Founder. */
export const HELP_PRO_BLOCKS: readonly string[] = ["savedFilters"];
export const HELP_PRO_FAQS: readonly string[] = ["relaunchFounderBadge"];

/**
 * Fjern omtale af Pro fra en hjælpetekst: en sætning om CZ Pro udgår, og en parentes med Pro
 * udgår af sin sætning ("... in a queue (5 jobs, 25 with Pro) and starts ...").
 */
export function withoutProMentions<T>(text: T): T {
  if (typeof text !== "string" || !/\bPro\b/.test(text)) return text;
  return text
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !/\bCZ Pro\b/.test(sentence))
    .join(" ")
    .replace(/ \([^()]*\bPro\b[^()]*\)/g, "") as T;
}

interface NoteText { title?: string; body?: string }
interface PatchNoteChange { topic?: string; en?: NoteText; da?: NoteText }

// "Pro" med stort er abonnementet. "Pro Cycling Manager" er et andet spil, og "Pro Team" et niveau.
const PRO_WORD = /\bPro\b(?! (?:Cycling|Team)\b)/;
const SALES_WORDS = /founder|\bpremium\b|checkout|subscri(?:ption|ber)|abonne|terms of sale|handelsbetingelse/i;
// Selve mærket bliver i appen, så en note om udseendet af Founder-mærket er ikke salg.
const FOUNDER_MARK = /founder[- ](?:mark|badge|mærke)[a-zæøå]*/gi;
// Teknisk ord for live-opdatering, ikke et abonnement.
const REALTIME = /realtime[- ]subscriptions?/gi;

/** Handler patch noten om Pro, Founder eller køb? Så skjules den i appen. */
export function isProPatchNote(change: PatchNoteChange): boolean {
  const text = [change.topic, change.en?.title, change.en?.body, change.da?.title, change.da?.body]
    .filter(Boolean)
    .join(" \n ")
    .replace(FOUNDER_MARK, "")
    .replace(REALTIME, "");
  return PRO_WORD.test(text) || SALES_WORDS.test(text);
}
