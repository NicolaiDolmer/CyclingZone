// Patch notes bor i patch-notes/released/<version>.json, én fil pr. udgave (store.mjs).
// Skriv aldrig noter her: en PR lægger et fragment i patch-notes/pending/, og merge-toget
// giver det nummer og dato (patch-notes/README.md). Kun Node importerer dette modul.
import { readReleased } from "./patch-notes/store.mjs";

export const PATCHES = readReleased();
