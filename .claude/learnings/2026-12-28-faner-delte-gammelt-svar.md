# Faner, der deler svar, kunne vise noget fra før spillerens handling (#9369)

**Hvad skete der:** Første udgave af de delte svar mellem faner lod en ny fane bruge et svar, en anden fane havde hentet kort før. Havde spilleren i mellemtiden gemt en trup eller besvaret et tilbud, viste den nye fane det gamle. Fundet i den uafhængige kontrol, før noget blev lagt op.

**Rodårsag:** Kravet "kun et svar hentet efter handlingen" fandtes kun i den fane, der handlede. En ny fane eller en genindlæsning kendte ikke handlingen.

**Rettet:** Tal, som spillerens handlinger eller nye beskeder ændrer (indbakke, forum), kræver altid et svar hentet efter kaldet selv. Så deles kun kald, faner sender samtidig. Kun svar, handlinger ikke ændrer, må deles på alder.

**Fang den næste gang:** Spørg for hvert svar, der gemmes: "Hvad viser en ny fane, hvis spilleren handlede for ét sekund siden?" `9369-many-tabs.spec.ts` kræver, at indbakke, forum og udtagelsespåmindelse hentes friskt i hver ny fane.
