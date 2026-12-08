// Storybook-attrap for src/lib/playerFeatureFlags.js (#9065 komponent 2).
// Kataloget viser komponenterne med de mærker, de har i spillet; flagene her
// tænder kun visningen i Storybook og rører ikke spillets rigtige flag.
// Rytterkortet ved hover (rider_hover_card) er slukket: det henter fra backend
// og flere tabeller, og hører til sin egen katalogkomponent med egne testdata.
export async function fetchPlayerFeatureFlags(): Promise<Record<string, boolean>> {
  return {
    champion_jerseys_7824: true,
    talent_marks_7879: true,
    rider_hover_card: false,
  };
}
