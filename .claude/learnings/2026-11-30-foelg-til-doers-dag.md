# 30/11: følg til dørs-dag — læringer

1. **Ventere skal tjekke main-CI først.** En ventende merge-kø merget #8917, mens main var rød (infra-hæng i workflow-output-guard). Merge-kø-ventere må aldrig starte, før main-CI er grøn.
2. **Patch notes tjekkes mod live-tilstand, ikke mod PR-teksten.** 7.540 og 7.502 lovede noget andet end prod viste; begge måtte rettes med `[patch-history-correction]`.
3. **"Sæt på beta" virker ikke for binære flag.** `training_w1_v2` lå i `PLAYER_VISIBLE_BINARY_FLAG_KEYS`, så "beta" var off for alle. Tjek listen, før ejeren lover beta; kun-skærm-flag skal ikke være binære (#8938).
4. **Billeder på rigtige data, med ægte tal-format.** Wireframes med spænd ("55-80") var forkerte; spillet viser ét tal + et ord.
5. **Ingen spillertal på GitHub.** To `gh issue create` blev afvist; skriv issues uden antal.
6. **Stop egne rettelser, når en ny session overtager samme PR.** To skrivere på samme branch giver konflikter; overdrag fund som kommentar i stedet.
