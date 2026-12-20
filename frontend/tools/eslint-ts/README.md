# frontend/tools/eslint-ts

Her ligger typescript-eslint med TypeScript 6. Den bruges kun af `frontend/eslint.config.js` (#5271).

## Hvorfor mappen findes

- typescript-eslint 8.75 kan kun parse med TypeScript 6-API'et (peer `typescript >=4.8.4 <6.1.0`).
- Frontend bruger TypeScript 7 (`typescript` i `frontend/package.json`), ligesom Vercel gør, når den bygger edge-funktioner og `api/`. Vercel oversætter med den `typescript`, der ligger i frontend-roden. Med TypeScript 6 dér kunne Vercel ikke følge `.ts`-importerne, og preview-deployet fejlede.
- Mappen har sin egen `package.json` og lock. Derfor finder typescript-eslint TypeScript 6 her, mens roden beholder TypeScript 7.

## Sådan bliver den installeret

`ensure.mjs` kører `npm ci` i mappen, når `node_modules` mangler, eller når lockfilen har ændret sig. `eslint.config.js` kalder den, før den indlæser typescript-eslint. Derfor bliver mappen installeret af CI-lint, preflight (`npm run lint`), lint-staged og editoren uden et ekstra trin.

- Samtidige lint-kørsler deler én installation. En proces tager låsen med `mkdir .install-lock` og opretter en undermappe med PID og et unikt token. npm registrerer sit eget PID og token her via `NODE_OPTIONS --import`, så installationen stadig er beskyttet, hvis editoren stopper ESLint.
- En venter må kun rydde op, når `process.kill(pid, 0)` melder `ESRCH` for både ejer og installationsprocesser. Kun den, der fjernede ejerens token, må fjerne låsemappen. En tom lås kan tilhøre en ældre version og fjernes derfor ikke automatisk. Ved en efterladt tom lås skal du først kontrollere, at ingen installerer i mappen.
- Efter 10 minutters ventetid giver den ventende proces op. En langsom ejer beholder låsen. Ved `EPERM` og `EBUSY` holder processen pause før næste forsøg. Forsvinder markøren under læsning, kontrolleres den igen under låsen.
- `npm ci --include=dev` tager pakkerne med, også under `NODE_ENV=production` eller `omit=dev`. Markøren skrives først, når `@typescript-eslint/parser` og TypeScript 6 kan findes.
- `.npmrc` sætter `legacy-peer-deps=true`. ESLint selv installeres derfor ikke her. typescript-eslint bruger frontendens ESLint, som den finder ved at slå op opad i mappetræet.
- Versionerne følger 7-dages-reglen (#4552). Opdatér med `npm install --package-lock-only --ignore-scripts --before=<dato for 7 dage siden>`.

## Hvornår den kan fjernes

Mappen kan fjernes, når typescript-eslint understøtter TypeScript 7. Flyt så `typescript-eslint` tilbage i `frontend/package.json`, og importér den direkte i `eslint.config.js`.
