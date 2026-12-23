# Postmortem · 2026-12-23 · Et genoptaget sæsonskifte mistede pensionsbeskeder og historik

## Hvad skete der?
Koden til sæsonskiftet blev læst igennem, da generalprøven skulle stoppe midt i aldringen. Blev et skift stoppet dér og genoptaget, ville ryttere fra før stoppet mangle et punkt på udviklingskurven, og deres manager ville ikke få besked om pensionen. Evner, pension og frigivelse var ikke ramt. Det er aldrig sket: alle tidligere skift har fuld historik.

## Root cause
`developRidersForSeason` skrev historik og beskeder efter den sidste rytter og kun for dem, den selv havde nået. Genoptagelsen springer de færdige over, så ingen kørsel huskede dem. Fejlede genoptagelsen før aldringen, fortsatte skiftet til frigivelsen, og så var der intet hold at skrive til.

## Fix
`backend/lib/riderProgressionEngine.js`: `finishSeasonDevelopment` bygger begge dele af `rider_development_log` og kører altid, også når aldringen fejler. Punktets dato er loggens, og beskeden har en fast nøgle pr. rytter og sæson, så begge dele kun kan komme én gang.

## Forhindret-fremover
`backend/lib/agingResume9302.pglite.test.js` dræber skiftet før, midt i og efter aldringen, flere gange og hen over midnat, med gradvis aldring slukket og tændt. Resultatet skal være det samme som et helt skift. Generalprøvens G6B og G11 stopper samme sted på en kopi af spillet.

## Læring
Et trin, der kan genoptages, må ikke bygge sit efterarbejde af det, den enkelte kørsel har i hukommelsen. Byg det af det, der er gemt.
