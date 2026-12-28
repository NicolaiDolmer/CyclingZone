# Et rolleskift gemte rollen, men ikke planen (#9993)

**Symptom:** Efter et skift til fx fri rolle blev kun en del af taktikken gemt. "Gem resten" fejlede igen og igen, og
kun en genindlæsning hjalp. Samme fane bruges på løbssiden og i planlægningen, så begge var ramt.

**Rodårsag:** Tre ting oven i hinanden. (1) `pickRole` ændrede kun rollen; rytterens gamle opgaver blev i kladden, også
når den nye rolle ikke må have dem. (2) Et gem var to skrivninger: rollerne først, så ordren, som serveren afviste med
`stage_plan_task_not_for_role`. Et nyt forsøg sendte samme ugyldige plan. (3) Rollen gælder resten af løbet, men kun
den åbne etapes ordre blev sendt, så senere etapers planer kunne blive ugyldige uden et ord.

**Fix:** `roleChangePlans9993.ts` giver en rytter rollens forslag, når hans plan ikke er gyldig i rollen, på alle etaper
skiftet gælder. En gyldig plan røres ikke. `PUT /stage-roles` tager ordrerne med, prøver dem mod de nye roller før
noget skrives, og `save_race_tactics_plan_9993` skriver begge dele i én transaktion. Fejlkoderne har fået ord på alle sprog.

**Læring:** Når to felter valideres mod hinanden, skal de ændres sammen i kladden og skrives sammen. "Prøv igen" må aldrig
sende præcis det, serveren lige har afvist. En mock, der altid svarer `{ok:true}`, kan ikke finde den slags: prøven her
afviser med de samme regler som serveren.
