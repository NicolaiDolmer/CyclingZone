# Gamle bonusmål fulgte med i hver ny plan (#10017)

**Symptom:** Samme bonusmål stod flere gange i bestyrelsens plan, og de gamle talte med i dommen.

**Årsag:** #8118 gav nye bonusmål en sæson, men lod mål uden sæson opføre sig som før, "indtil de er
stemplet". De gamle mål fik aldrig et stempel. Reglen var altså åben ved
manglende data, og hver ny underskrift bar målene videre.

**Rettelse:** Et bonusmål uden sæson gælder aldrig. Underskriften slår sæsonen op på tilbuddet, og
et nyt mål kan ikke længere gemmes uden sæson, når planen kendes.

**Forebyggelse:** Når et nyt felt afgør, om noget gælder, skal manglende felt betyde "gælder ikke",
eller også skal udfyldningen af de gamle rækker være en del af samme leverance. En kommentar om en
senere datareparation er ikke en plan. Søg efter alle læsere af målene: dommen og underskriften
havde filteret, men Boardroom, anmodninger og den gamle side læste rækkerne råt.
