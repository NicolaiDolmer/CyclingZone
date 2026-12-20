// Faste testryttere til TASTE-kataloget. Opdigtede navne, ingen spillerdata.
export const CATALOG_RIDERS = {
  plain: { id: "sb-rider-plain", firstname: "Ada", lastname: "Pedersen" },
  world: { id: "sb-rider-world", firstname: "Mathilde", lastname: "Villeneuve" },
  national: { id: "sb-rider-national", firstname: "Jonas", lastname: "Kristiansen" },
  talent: { id: "sb-rider-talent", firstname: "Liv", lastname: "Halvorsen" },
  nextGen: { id: "sb-rider-nextgen", firstname: "Tomás", lastname: "Echeverría" },
  both: { id: "sb-rider-both", firstname: "Noor", lastname: "van den Broeck" },
  long: { id: "sb-rider-long", firstname: "Maximiliano Alejandro", lastname: "Fernández-Castellanos de la Vega" },
} as const;

export const CATALOG_TABLES: Record<string, Record<string, unknown>[]> = {
  teams: [{ id: "storybook-team", user_id: "storybook-viewer" }],
  riders: [{
    ...CATALOG_RIDERS.plain,
    birthdate: "2003-04-04",
    nationality_code: "DK",
    primary_type: "climber",
    team_id: "storybook-team",
    team: { id: "storybook-team", name: "Northern Racing" },
    rider_condition: { form: 62, fatigue: 18 },
  }],
  seasons: [{ number: 7, status: "active" }],
  rider_champion_titles: [
    { rider_id: CATALOG_RIDERS.world.id, title: "world", scope: "", season_number: 7 },
    { rider_id: CATALOG_RIDERS.national.id, title: "national", scope: "DK", season_number: 7 },
    { rider_id: CATALOG_RIDERS.both.id, title: "national", scope: "BE", season_number: 7 },
  ],
  rider_talent_marks: [
    { rider_id: CATALOG_RIDERS.talent.id, mark: "top_talent", rider_type: "climber" },
    { rider_id: CATALOG_RIDERS.nextGen.id, mark: "next_gen", rider_type: "sprinter" },
    { rider_id: CATALOG_RIDERS.both.id, mark: "top_talent", rider_type: "classics" },
  ],
};
