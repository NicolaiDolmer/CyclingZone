// #9085 · Oversættelser i prøverne: de rigtige engelske tekster fra
// public/locales/en, med samme ICU-format som appen (src/i18n/index.js).
// Prøverne slår teksten op i `en` i stedet for at gentage den, så en
// tekstrettelse ikke vælter en prøve, men en manglende nøgle gør.
import { createInstance, type i18n as I18n } from "i18next";
import ICU from "i18next-icu";
import { initReactI18next } from "react-i18next";
import board from "../../../public/locales/en/board.json";
import common from "../../../public/locales/en/common.json";
import errors from "../../../public/locales/en/errors.json";
import pro from "../../../public/locales/en/pro.json";
import rider from "../../../public/locales/en/rider.json";
import riderTypes from "../../../public/locales/en/riderTypes.json";
import squad from "../../../public/locales/en/squad.json";
import training from "../../../public/locales/en/training.json";
import trainingR5 from "../../../public/locales/en/trainingR5.json";

export const en = { board, common, errors, pro, rider, riderTypes, squad, training, trainingR5 };

export function createTestI18n(): I18n {
  const instance = createInstance();
  void instance.use(ICU).use(initReactI18next).init({
    lng: "en",
    fallbackLng: "en",
    nsSeparator: ":",
    keySeparator: ".",
    ns: Object.keys(en),
    defaultNS: "common",
    resources: { en },
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
    initAsync: false,
  });
  return instance;
}
