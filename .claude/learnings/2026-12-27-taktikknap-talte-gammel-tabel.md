# Taktikknappen sagde "2 of 3 done", selv om taktikken var gemt (#9951)

**Symptom:** En spiller havde gemt sin taktik, men knappen på løbssiden viste stadig et uafsluttet punkt.

**Rodårsag:** Tælleren læste kun den gamle tabel (`race_stage_roles`) og krævede en indsats, der afveg fra normal.
Gem i etapeplanen skriver `race_team_orders`, og et bevidst "normal" til alle talte aldrig. Samme side havde allerede
den rigtige regel (`v6PlanState`, brugt i etapestriben), så to flader svarede forskelligt på samme spørgsmål.

**Fix:** Knappen bruger `tacticsButtonState` oven på `v6PlanState`. Intet tal. Ukendt tilstand vises neutralt.

**Læring:** Når en ny kilde til et valg indføres, så søg alle læsere af den gamle ("er det sat?"), ikke kun skrivestien.
Status om "gemt" skal komme fra én regel.
