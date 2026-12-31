# Postmortem · 2026-12-24 · Beskeden krævede en kaptajn, selv når en sprinter var nok

## Hvad skete der?
Manglede holdet en leder, stod der "Vælg en kaptajn", også i løb hvor en sprinter må være eneste leder.

## Root cause
Reglen blev udvidet i #6321, men fejlkoden og teksten blev ikke. Kode og besked fulgtes ikke ad.

## Fix
Server og side sender nu `selection_captain_or_sprinter_required` i de løb. Andre løb beholder den gamle tekst.

## Forhindret-fremover
Prøver på server og side dækker begge slags løb, en prøve kræver teksten på alle fem sprog, og en browserprøve ser den på løbets side.

## Læring
Når en regel bliver mildere, skal beskeden om reglen med i samme ændring.
