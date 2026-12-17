# Postmortem · 2026-12-15 · Achievement-kategorier vist rå fra databasen (#9358)

## Hvad skete der?
Engelske spillere så danske overskrifter ("Auktioner", "Hold", "Sæson") over achievement-grupperne på managerprofilen. Discord-feedback 13/12: "Manager page is not fully translated". Samme issue: dansk "Rullende" skulle være "Bølget".

## Root cause
`frontend/src/pages/ManagerProfilePage.jsx` viste `achievements.category` direkte i `<h2>`. Kolonnen indeholder danske værdier (prod 15/12: auktioner, hemmelig, hold, sæson, transfers). Selve JSX'en havde ingen hårdkodet tekst, så hverken lib-strings eller leak-check så problemet: den danske tekst kom fra databasen ved runtime.

## Fix
- #9387 (merge f0e58048): kendte kategorier mappes til `team.json` `manager.achievementCategory.*` i alle fem sprog. En ukendt værdi vises rå som før.
- Samme PR: `da/rider.json` "Rullende" -> "Bølget", og `da/help.json` bruger "bølget" for rolling.

## Forhindret-fremover
- Ved review: en DB-kolonne, der renderes direkte som tekst (`{row.category}`, `{row.title}`), er et i18n-fund, også når JSX'en ser ren ud. Slå værdien op i i18n med DB-værdien som fallback (mønstret fra `AchievementBadge`: `t(key, { defaultValue })`).
- Nye i18n-nøgler skal i alle fem sprog (en, da, es, fr, nl) i samme PR. `key-coverage` og `delta-pending` fejler ellers i CI. Kør `node scripts/i18n-check-keys.mjs` og `node scripts/i18n-check-delta-pending.mjs` lokalt før push.
- En DB-værdi med æ/ø/å som nøgle i kode udløser leak-check. Skriv den som unicode-escape (`"s\u00e6son"`).

## Læring
De statiske i18n-tjek ser kun tekst i koden. Tekst, der kommer fra databasen, når skærmen uden at passere nogen vagt, så den skal fanges ved review. Og "en + da" er ikke nok: repoet har fem sprog, og CI kræver dem alle.
