// #7250 (før #2700) · Prøvekørsel af påmindelsen før sæsonskiftet. Kun læsning.
//
//   node scripts/notifySeasonTransitionRisk.js
//   node scripts/notifySeasonTransitionRisk.js --step=48h
//   node scripts/notifySeasonTransitionRisk.js --planned-at=2026-12-26T14:30:00Z
//
// Viser antal modtagere og eksempelbeskeder fra PRÆCIS den kode, jobbet bruger
// (lib/seasonTransitionReminder7250.js). --planned-at prøver en dato uden at
// gemme den. Holdnavne printes aldrig; tallene er private og må ikke på GitHub.
//
// Scriptet kan ikke sende. Det gamle --live er fjernet, så der kun er én vej til
// spillerne: jobbet bag season_transition_reminder_enabled med varig dedup.

import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { previewSeasonTransitionReminder, REMINDER_STEPS } from "../lib/seasonTransitionReminder7250.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

function option(name, fallback) {
  const hit = process.argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

async function main() {
  if (process.argv.includes("--live")) {
    throw new Error("--live findes ikke længere (#7250). Påmindelsen sendes af jobbet, når ejeren tænder season_transition_reminder_enabled.");
  }
  const step = option("step", "7d");
  if (!REMINDER_STEPS.includes(step)) throw new Error(`--step skal være en af: ${REMINDER_STEPS.join(", ")}`);
  dotenv.config({ path: join(__dirname, "../.env"), quiet: true });
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) throw new Error("Mangler SUPABASE_URL eller SUPABASE_SERVICE_KEY");

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  const { messages, ...summary } = await previewSeasonTransitionReminder({
    supabase, step, plannedAtOverride: option("planned-at", null),
  });
  console.log("=== Påmindelse før sæsonskiftet: prøvekørsel, intet sendes (#7250) ===");
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.date.ok) console.log(`\nDatoen kan ikke bruges (${summary.date.reason}): jobbet ville ikke sende noget. Prøv med --planned-at=<tidspunkt>.`);
  messages.forEach((byLanguage, index) => {
    for (const [language, { title, message }] of Object.entries(byLanguage)) {
      console.log(`\n[Hold ${index + 1}, ${language}] ${title}\n${message}`);
    }
  });
}

main().catch((err) => { console.error("FEJL:", err.message); process.exitCode = 1; });
