# #8970 · A comeback needs a race-ready senior squad

Parking allowed contracts to expire while a team was out of the league. The comeback paths moved the team to a pool and kept its existing roster as-is, so a team could be placed without enough riders to start a race.

The new write uses the same birth and contract logic as a new team's weak starter core. It commits only the missing senior riders with a receipt under the team lock. A retry or a sale cannot trigger a second fill for the same return. Dashboard catch-up only runs for a team that already returned this season. Use an owned synthetic fixture to verify the route, race selection and visuals.
