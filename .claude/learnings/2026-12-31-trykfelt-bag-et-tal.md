# Postmortem · 2026-12-31 · Trykfeltet gik ned bag et tal, der selv kan trykkes på

## Hvad skete der?
Navnet "Potentiale" på rytterprofilen har et usynligt trykfelt, så det kan rammes med en finger (#8281). Feltet gik 16 px ned under navnet. Dér ligger tallet, som selv er en knap med sin egen forklaring. Et tryk lige under navnet kunne åbne den forkerte forklaring, og kun de øverste ca. 34 px af navnets felt kunne rammes.

## Root cause
Feltet var angivet som afstande over og under navnet, ikke som en højde. Prøven så kun på felter, hvor der ikke er en knap nedenunder.

## Fix
`frontend/src/components/ui/HelpLabel.tsx`: feltet er 44 px højt og går op over navnet, kun 4 px ned.

## Forhindret-fremover
Prøven i `8281-rider-profile-top.spec.ts` måler højden og ser efter, at både top og bund af feltet rammer navnet og ikke noget andet.

## Læring
Et usynligt trykfelt skal prøves med det, der ligger ved siden af. Mål, hvad et tryk rammer, ikke kun hvor stort feltet er.
