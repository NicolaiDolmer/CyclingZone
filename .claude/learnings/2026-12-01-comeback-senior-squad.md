# #8970 · A comeback needs a race-ready senior squad

Parking allowed contracts to expire while a team was out of the league. The comeback paths moved the team to a pool and kept its existing roster as-is, so a team could be placed without enough riders to start a race.

The new write uses the same birth and contract logic as a new team's weak starter core. It commits only the missing senior riders with a receipt under the team lock. A retry or a sale cannot trigger a second fill for the same return. Dashboard reads the receipt from the comeback transaction. Season turnover counts only riders contracted for the receiving season, because expired contracts are released after placement. Use an owned synthetic fixture to verify the route, race selection and visuals.

The first browser fixture gave two races the same display name and different start times. Compare both Dashboard paths using the same race ID and scheduled start. The standalone selection card yields while the comeback guide is visible. The next-actions card keeps its own visibility rule.
