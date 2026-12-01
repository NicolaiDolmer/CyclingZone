// The instant-entry and bonus-choice database guards accept these exact JSON string stages.
export const TRAIN_NOW_INSTANT_FLAG_KEY = "training_train_now_instant";

export const evaluateTrainNowInstantFlag = (value, { isBetaTester = false } = {}) =>
  value === "on" || (value === "beta" && isBetaTester === true);
