import { SALARY_RATE_PRODUCTION } from "./economyConstants.js";

export const LEVEL_SALARY_MODEL_ID = "level1";
export const LEVEL_SALARY_CONFIG_KEY = "rider_production_value_level1_params";
const MAX_LEVEL = 99;
const MAX_DATABASE_INTEGER = 2 ** 31 - 1;

export interface LevelSalaryModel {
  model_id: typeof LEVEL_SALARY_MODEL_ID;
  /** Private wage table, one entry per whole level from 0 to 99. */
  salaries: readonly number[];
}

export function levelSalaryBasis(level: number, model: LevelSalaryModel): number {
  const clamped = Math.max(0, Math.min(MAX_LEVEL, level));
  const floor = Math.floor(clamped);
  const low = model.salaries[floor];
  const high = model.salaries[Math.min(MAX_LEVEL, floor + 1)];
  const salary = Math.round(low + (high - low) * (clamped - floor));
  return Math.round(salary / SALARY_RATE_PRODUCTION);
}

export function parseLevelSalaryModel(raw: unknown): LevelSalaryModel | null {
  const config = raw as { model_id?: unknown; salaries?: unknown } | null;
  if (config?.model_id !== LEVEL_SALARY_MODEL_ID || Object.keys(config).length !== 2
    || !Array.isArray(config.salaries) || config.salaries.length !== MAX_LEVEL + 1) return null;
  let previous = 0;
  for (const salary of config.salaries as unknown[]) {
    if (typeof salary !== "number" || !Number.isFinite(salary)) return null;
    const rounded = Math.round(salary);
    if (rounded <= previous) return null;
    previous = rounded;
  }
  const salaries = Object.freeze([...config.salaries as number[]]);
  const model = Object.freeze({ model_id: LEVEL_SALARY_MODEL_ID, salaries });
  return levelSalaryBasis(MAX_LEVEL, model) > MAX_DATABASE_INTEGER ? null : model;
}
