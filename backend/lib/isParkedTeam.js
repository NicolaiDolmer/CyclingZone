/**
 * Er holdet parkeret? Den ene definition, som både sweepen og økonomien
 * (economyEngine.processSeasonStart/processTeamSeasonEnd) bruger. Et felt der
 * mangler (fx en select uden parked_at), tæller som ikke parkeret, så en
 * glemt kolonne aldrig stopper sponsor eller bestyrelse for et aktivt hold.
 *
 * @param {{ parked_at?: string|null }|null|undefined} team
 * @returns {boolean}
 */
export function isParkedTeam(team) {
  return team?.parked_at != null;
}
