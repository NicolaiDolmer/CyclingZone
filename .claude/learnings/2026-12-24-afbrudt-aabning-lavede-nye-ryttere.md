# En afbrudt åbning af en ungdomsgruppe efterlod halvfærdige ryttere (#8931)

**Hvad:** `openYouthGroup8931.mjs` trak et nyt id ved hver kørsel. Blev den afbrudt, efter at rytterne var indsat, men før kontrakterne, lavede næste kørsel nye ryttere i stedet for at gøre de første færdige. De halvfærdige talte stadig mod klubbens loft. Codex fandt det på #9823, før scriptet var brugt.

**Rodårsag:** genoptagelsen fra omlægningen bygger på en gemt plan (`youth_season_runs`). Åbningen genbrugte rytterskrivningen, men ikke den gemte plan. Prøven afbrød kun, efter at alle ryttere var færdige.

**Rettelse:** de påbegyndte ryttere findes i databasen med hele lodtrækningen. Prøvekørslen tager dem med i planen og gør dem færdige.

**Forebyggelse:** en skrivning i flere trin prøves med en afbrydelse efter hvert trin og to gange i træk, og prøven tæller rækkerne bagefter.
