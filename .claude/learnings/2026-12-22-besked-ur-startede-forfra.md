# Postmortem · 2026-12-22 · Beskeder i hjørnet blev stående for længe

## Hvad skete der?
Kom der en ny besked, mens en ældre stadig stod i hjørnet, fik den ældre hele sin tid forfra (#9701).

## Root cause
`ToastViewport` styrede alle ure samlet. Når listen eller luk-funktionen skiftede, blev alle ure ryddet og startet igen.

## Fix
PR #9750, `8da158d2c`. Uret starter, når beskeden kommer, og ryddes kun, når netop den forsvinder, eller siden forlades (`frontend/src/components/ui/toastTimers.ts`).

## Forhindret-fremover
`toastTimers.test.ts` bruger falsk tid og to beskeder, der kommer forskudt.

## Læring
Et ur, der hører til ét element, skal følge elementet og ikke listen. Prøv altid med to elementer, der ikke starter samtidig.
