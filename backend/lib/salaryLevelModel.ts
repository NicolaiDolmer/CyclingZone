import { SALARY_RATE_PRODUCTION } from "./economyConstants.js";

export const LEVEL_SALARY_MODEL_ID = "level1";
export const LEVEL_SALARY_CONFIG_KEY = "rider_production_value_level1_params";
const MAX_LEVEL = 99;
const MAX_DATABASE_INTEGER = 2 ** 31 - 1;

export interface LevelSalaryModel {
  model_id: typeof LEVEL_SALARY_MODEL_ID;
  fit: { a: number; b: number; c: number };
}

function salaryAtLevel(level: number, { a, b, c }: LevelSalaryModel["fit"]): number {
  return Math.round(Math.exp(a + b * level + c * level * level));
}

export function levelSalaryBasis(level: number, model: LevelSalaryModel): number {
  const clamped = Math.max(0, Math.min(MAX_LEVEL, level));
  return Math.round(salaryAtLevel(clamped, model.fit) / SALARY_RATE_PRODUCTION);
}

export function parseLevelSalaryModel(raw: unknown): LevelSalaryModel | null {
  const config = raw as { model_id?: unknown; fit?: Partial<LevelSalaryModel["fit"]> } | null;
  if (config?.model_id !== LEVEL_SALARY_MODEL_ID || Object.keys(config).length !== 2
    || !config.fit || Object.keys(config.fit).length !== 3) return null;
  const { a, b, c } = config.fit;
  if (typeof a !== "number" || typeof b !== "number" || typeof c !== "number"
    || ![a, b, c].every(Number.isFinite)) return null;
  // The exponent's derivative is linear. Check both ends of the interval.
  const endSlope = b + 2 * c * MAX_LEVEL;
  if (b <= 0 || !Number.isFinite(endSlope) || endSlope <= 0) return null;
  const fit = Object.freeze({ a, b, c });
  const model = Object.freeze({ model_id: LEVEL_SALARY_MODEL_ID, fit });
  if (levelSalaryBasis(MAX_LEVEL, model) > MAX_DATABASE_INTEGER) return null;
  let previous = 0;
  for (let level = 0; level <= MAX_LEVEL; level += 1) {
    const salary = salaryAtLevel(level, fit);
    if (!Number.isFinite(salary) || salary <= previous) return null;
    previous = salary;
  }
  return model;
}
