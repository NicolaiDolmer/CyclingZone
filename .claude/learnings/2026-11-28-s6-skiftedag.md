# Skiftedagen S5→S6 (28/11): tre ting der gik galt, og hvad der forhindrer dem næste gang

## 1. Main blev rød efter en patch note med en ny kontakt (#8881 → #8888)
**Hvad:** patch note 7.535 gatede på `training_day_override_8592`. Main-CI (patch-notes-numbering)
blev rød, fordi kontakten manglede i `PLAYER_VISIBLE_FLAG_KEYS`. Rettelsen krævede yderligere to
kopier: preview-mockens allowlist (`frontend/src/preview/betaAccessMock.js`) og de forventede
nøgler i `backend/api/featureFlagsApi.test.js`. Bagefter blev `registry-flags` rød på alle PR'er,
fordi `docs/FEATURE_REGISTRY.yml` stadig stod på `building`, mens kontakten var on.
**Forebyggelse:** når en spillersynlig kontakt tændes, sker fire ting i SAMME PR som patch noten:
`PLAYER_VISIBLE_FLAG_KEYS` + preview-mockens kopi + featureFlagsApi-testens lister + registry
`state: live` (+ `node scripts/generate-feature-status.mjs`). Kør `node --test
frontend/src/lib/patchNotes.test.js backend/api/featureFlagsApi.test.js` før merge.

## 2. Merge-stoppet blev brudt med 7 minutter (#8867 merget 15:07)
**Hvad:** merge-køen ventede på CI og fortsatte selv efter kl. 15. Ingen skade, men det var præcis
den læring (L4), drejebogen skulle forhindre.
**Forebyggelse:** start sidste kø senest 14:15 på en skiftedag, og stop køen manuelt kl. 15
(`scripts/merge-queue.ps1` har intet stoptidspunkt). Kandidat til en `-StopAt`-parameter.

## 3. Prognosen hopper ved skiftet, fordi motoren ældes på én gang
**Hvad:** skift-beviset for trend-prognosen (#8604) viste, at mange ryttere flyttede sig mærkbart
ved skiftet. Det skyldtes ikke faktor-målingen (en kontrolkørsel med fast faktor gav samme
spredning). Motoren ældede rytterne på én gang ved skiftet, mens prognosen regner med løbende
aldring. Tallene står privat (AGENTS regel 17), ikke her.
**Forebyggelse:** ejer 28/11: daglig aldring (design + målt baseline + Fable før første PR).
Trend-prognosen tændes ikke, før et nyt skift-bevis viser stabile tal.

## Gik godt
Ét skift uden løkke, force kun på `no_active_auctions`, snapshots før "Afslut sæson",
nulstillingerne efter aftenens træning (#8886), kontakterne tilbage i samme skridt,
H0-paritet før H1/H2, og en uafhængig gennemgang mod alle tidligere læringer.

## 4. H2 brød formprogram-tavlen i 2 timer (21:52 → 23:48)
**Hvad:** `training_peak_from_ticks_6490` tændt 21:05. Kvitteringsvejen sorterede RPC-svaret på
`game_day`, som ikke var i select-listen; PostgREST afviser det ("column record.game_day does not
exist"). `/api/peak-plans/board` fejlede for alle; spillere kunne ikke lave trupper/formprogrammer.
Testene brugte en fake, der accepterede alt. Ejeren opdagede det, ikke vi.
**Forebyggelse:** efter hver tænding kaldes de spillervendte endpoints, der læser kontakten
(her tavlen), og Sentry tjekkes 15 min efter, FØR næste skridt. Fakes for RPC skal afvise en
sortering på en kolonne, der ikke er valgt (test i #8896). Slukket 23:48; gen-tænding = ejer-go.

## 5. Main rød i en time efter #8806 (00:08 → 01:00, 29/11)
**Hvad:** #8806 strammede pagineringsvagten og var grøn på sin egen base. #8836 var merget ind i
mellemtiden med to opslag, som den strammere vagt fangede; main-CI (static-guards) blev rød.
Rettet i #8897 (`pagination-safe`-begrundelser, prod-max 46 løb pr. sæson/division).
**Forebyggelse:** en PR, der strammer en vagt, skal køre vagten mod frisk main lige før merge
(update-branch), ikke kun mod sin oprindelige base.
