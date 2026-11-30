# 2026-11-30: merge-køen kunne merge forbi rød review-gate (#8935, #8944 punkt 1)

## Hvad skete
#8935 stod i merge-køen med alle 29 påkrævede checks grønne. `review-gate` var rød med 3 uløste Codex-fund (P1, P1, P2) på commit 47ffc8e. Hovedsessionen stoppede køen manuelt.

## Rodårsager
1. **Check-status er ikke review-status.** Køen læste kun seneste `review-gate`-check. Det er et øjebliksbillede: et Codex-fund på samme commit bliver først synligt, når refresh-jobbet har genkørt gaten (Actions-kø, minutter til længere). `review-gate` var heller ikke påkrævet i branch protection, og køen merger med `--admin`.
2. **Risikolisten manglede træning og data.** Ca. 200 backend-filer om træning, udvikling, potentiale, ungdomspladser, generatorer og reparationer var "lav risiko" og krævede kun Codex.

## Rettelse
- Køen evaluerer gaten live på det pinnede hoved (`review-gate.mjs merge-check`) i planen, i frisk-tjekket og lige før merget; rød = SKIP med gatens begrundelse.
- Ny risiko `traening` + `data` i `scripts/review-gate.mjs` (+ `.coderabbit.yaml`).
- Ejeren gør `review-gate` påkrævet i branch protection (vejledning i `docs/GITHUB_WORKFLOW.md` §Review-gate).

## Læring
- En gate der håndhæves via et check skal også håndhæves der, hvor merget sker, med frisk evaluering bundet til det commit der merges. Et grønt check er kun et øjebliksbillede.
- Når ejeren nævner risiko-områder ("motor, økonomi, træning, data"), så kontrollér klassifikatoren fil for fil mod `git ls-files`, ikke kun mod reglernes navne.
