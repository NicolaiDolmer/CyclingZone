// Synthetic wage table shared by unit and database tests.
export const FIXTURE_LEVEL_SALARY_MODEL = Object.freeze({
  model_id: "level1",
  salaries: Object.freeze(Array.from({ length: 100 }, (_, level) => 700 + 40 * level + 3 * level * level)),
});
