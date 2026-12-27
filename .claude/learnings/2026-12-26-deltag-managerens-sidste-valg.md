# Postmortem · 2026-12-26 · Køen til ungdomsløb kunne slette et "Kun træning", manageren valgte bagefter

## Hvad skete der?
Valgte et hold "Kun træning", mens det ventede i køen bag Deltag, slettede køen valget, når holdet fik pladsen.
Og fortrød manageren, lige efter at serveren havde læst sin liste, kunne holdet blive tilmeldt igen.
Fundet i gennemgangen af #9898. Deltag er slukket, så ingen spiller er ramt.

## Root cause
Tilmeldingen og "Kun træning" gemmes hvert sit sted, og databasen huskede ikke, hvilket valg der kom sidst.
Reglen "tilmeldingen vinder" passede kun, når "Kun træning" var fra før tilmeldingen.
Fortrydelsen blev kun set, da listen blev læst, ikke under låsen.

## Fix
- `database/2026-12-30-8931-youth-seat-last-choice.sql`: tilmeldingen husker, hvilket "Kun træning" der stod
  (`train_only_since`). Er det et andet, når køen når til holdet, slutter tilmeldingen, og valget står.
- Den automatiske tilmelding ser under låsen, om den seneste tilmelding i sæsonen er fortrudt.
- En kort fejl, når kontakten læses, prøves igen to gange, så et nyt hold ikke mister pladsen af den grund.

## Forhindret-fremover
Prøver for begge rækkefølger, for samtidige valg på en rigtig PostgreSQL 17 og for planen til næste sæson.

## Læring
Når to valg kan ophæve hinanden, skal rækkefølgen gemmes sammen med det ene og læses under samme lås som
skrivningen. Sammenlign ikke tider fra to ure.

## Opfølgning 27/12
Kontrollen af #9947 fandt ét tilfælde til: Stod truppen allerede på "Kun træning", og blev valget sendt igen i
ventetiden, beholdt rækken sit gamle tidspunkt, så køen så det som valget fra før tilmeldingen. Nu får hvert
valg sit eget tidspunkt. Læring: når "samme værdi igen" også er et valg, må skrivningen ikke springes over.
