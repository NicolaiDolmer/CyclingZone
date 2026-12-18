// Typen for patchNotes.js, der eksporterer de udgivne noter fra patch-notes/released/
// (een JSON-fil pr. udgave, patch-notes/store.mjs). Typen staar her, saa tsc aldrig
// infererer en literal-union over alle noter (TS2590 paa main 26/11, da noterne var een
// stor literal). Formen valideres af scripts/check-patch-notes-*.mjs og lib/patchNotes.data.test.js.

export interface PatchNoteText {
  title: string;
  body?: string;
  [key: string]: unknown;
}

export interface PatchNoteChange {
  category?: string;
  audience?: string;
  rollout?: string;
  topic?: string;
  area?: unknown;
  image?: unknown;
  flag?: string;
  en: PatchNoteText;
  da: PatchNoteText;
  [key: string]: unknown;
}

export interface PatchNote {
  version: string;
  date: string;
  changes: PatchNoteChange[];
  [key: string]: unknown;
}

export declare const PATCHES: PatchNote[];
