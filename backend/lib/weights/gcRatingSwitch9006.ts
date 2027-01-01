// #9006: the one switch for the GC rating without descending.
//
// false = the GC rating counts descending, exactly as before.
// true  = descending is out of the shown GC rating, the best role and the Sunday values.
//         With the level1 wage model (#9003) chosen, new wages follow too.
//
// The server reads it through displayRecipes.js. The page is built from the same value:
// run `node scripts/generate-ability-registry.mjs` after changing it (CI fails otherwise).
// Turning it on or off is its own PR with the owner's yes. Order of the steps:
// docs/runbooks/9006-klassementsrating.md.
export const GC_RATING_WITHOUT_DESCENDING: boolean = false;
