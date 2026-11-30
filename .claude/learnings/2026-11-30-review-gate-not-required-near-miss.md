# 2026-11-30 · Merge-køen kunne merge en PR med rød review-gate (#8935)

## Hvad skete
Merge-køen (`scripts/merge-queue.ps1 -Pr 8938,8937,8936,8935`) ventede på #8935. Alle 29 påkrævede checks var grønne, men `review-gate` var rød med 3 uløste Codex-fund (P1: AI-hold kunne få juniorplads uden nok frie juniorer; P1: offentlig doc nævnte en intern tærskel; P2: restore talte gamle løb). `review-gate` er ikke et påkrævet check, og køen tjekker kun `gh pr checks --required`. Hovedsessionen opdagede det ved et manuelt tjek, stoppede køen og satte PR'en til kladde.

En uafhængig Claude-review af samme PR havde givet "BEMAERKNINGER, intet blokerende" og overset det vigtigste fund; Codex fandt det.

## Rodårsag
1. Sikkerhedsnettet (review-gate) er ikke koblet til merge-mekanismen.
2. Én reviewer var nok til at kalde PR'en klar på et risiko-område (data/ungdomspladser).

## Forebyggelse
- #8944 punkt 1 (ejer 30/11): `review-gate` bliver påkrævet i branch protection (ejeren slår til), og merge-køen nægter at merge uden grøn gate på HEAD (spor "merge-sikkerhed").
- Motor, økonomi, træning og data kræver både Codex og en uafhængig Claude-reviewer.
- Indtil da: før en kø startes, læs `statusCheckRollup` for `review-gate` og uløste review-tråde, ikke kun `--required`.

Refs #8931, #8935, #8944
