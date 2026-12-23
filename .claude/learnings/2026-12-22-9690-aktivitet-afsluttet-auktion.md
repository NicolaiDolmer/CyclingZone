# Aktivitet viste forkert udfald på afsluttede auktioner (#9690)

Historikken under Min Aktivitet brugte de aktive auktioners regel for, hvem der
fører. Den læser, hvor rytteren står i dag. Rytteren flytter efter hammerslaget,
så egne salg og garanterede salg stod som "Tabt". Rettet i #9691 (`15802b8ad`).

Auktionshistorik fik samme fejl rettet i #9477, men reglen lå kun på den side.
Derfor blev fejlen stående i Aktivitet.

- Et afsluttet udfald afgøres af de gemte felter for vinder og sælger, aldrig af
  rytterens nuværende hold.
- Når en regel rettes på én side, så søg efter andre sider med samme regel. Den
  ligger nu ét sted: `frontend/src/lib/auctionOutcome.ts`.
