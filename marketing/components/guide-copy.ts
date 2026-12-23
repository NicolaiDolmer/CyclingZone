import da from "../locales/da/start-guide.json";
import en from "../locales/en/start-guide.json";

export const guideCopy = { en, da } satisfies Record<"en" | "da", typeof en>;
export const guidePaths = { en: "/guides/getting-started", da: "/da/guides/kom-i-gang" };
