# Rytterdatabasen: skjulte intake-kandidater (#9138)

Admin-undtagelsen i riders-RLS giver admin-værktøjerne adgang til kandidater.
Det tidligere klientfilter sprang udelukkelsen over ved for mange tilbud og
ved fejl i id-opslaget. Potentialesorteringen stolede også på indsendte id'er.

Rytterdatabasen bruger nu den samme set-baserede synlighedsregel i et
security_invoker-view. Brug viewet til både listekald, indlejrede rytterdata
og validering af potentialesorteringens kandidater. Tilføjelsen kræver
schema-cache-reload efter migrationen og før frigivelse af de nye kald.

En lokal PG17-prøve med 1.600 skjulte kandidater reproducerede, at den gamle
liste returnerede 1.603 rækker for admin og tre for en almindelig spiller.
