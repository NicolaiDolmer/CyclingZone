# Sidste sæsons bonus blev stående i Bestyrelseslokalet (#9047)

Et bonustilbud ved sæsonslut gemmes uden sæson-id, fordi den nye sæson ikke
findes endnu. `stampUnscopedBonusOffers` giver det et id ved skiftet, men kun
hvis tilbuddet stadig er aktivt. Et tilbud accepteret inden da fik aldrig et id,
og `deriveBonusOffer` viste alle rækker uden id for altid.

Rettelsen er i visningen: en accepteret række uden id vises kun, når den er
accepteret på eller efter den aktive sæsons startdag i dansk tid.

En prøve sagde "null tæller altid med", men dækkede kun et aktivt tilbud.
Den accepterede række var derfor aldrig prøvet.

- Når et tomt felt betyder "ikke afgjort endnu", så prøv det i hver status.
- Et hook, der kun retter aktive rækker, efterlader dem, der skiftede status før.
