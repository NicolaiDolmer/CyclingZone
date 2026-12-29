# /pro sendte til betaling, efter at spilleren var gået videre (#10048)

## Symptom
Klik på køb, gå til en anden side i appen: et øjeblik efter blev man sendt til betalingssiden.

## Root cause
`startCheckout` i `ProUpgradePage.jsx` satte `window.location.href`, når svaret kom, uden at se, om siden stadig var fremme.

## Fix
`frontend/src/lib/pageVisit.ts`: kaldet afbrydes, når siden forlades, og adressen tjekkes igen lige før omdirigeringen.

## Forhindret-fremover
`pro-checkout-leave.spec.ts` prøver skift i appen, skift mens næste side hentes, ny side, normalt køb og fejl.

## Læring
En side fjernes først, når den næste sides kode er hentet. Det er derfor ikke nok at afbryde, når komponenten forsvinder.
Ved en hel sideindlæsning kommer `pagehide` først, når den nye side tager over. Chromium lader kaldet leve indtil da; `beforeunload` kommer med det samme.
