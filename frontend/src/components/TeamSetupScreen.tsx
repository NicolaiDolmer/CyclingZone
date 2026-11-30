import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Wordmark } from "./Brand";
import { CheckIcon } from "./ui/icons";
import { useReloadBlock, RELOAD_BLOCK_REASONS } from "../lib/reloadGate.js";
import type { TeamSetupStep } from "../lib/teamSetupProgress.ts";

// Første oplevelse (30/11, ejer-godkendt wireframe): én rolig skærm mens holdet
// oprettes, i stedet for et dashboard der hopper og genindlæser sig selv.
// Hakkerne kommer fra databasen (lib/teamSetupProgress.ts), aldrig fra et ur.
// Skærmen har fast højde pr. trin, så intet flytter sig når et hak lander.

export default function TeamSetupScreen({ teamName, steps }: { teamName: string; steps: TeamSetupStep[] }) {
  const { t } = useTranslation("common");
  // Et deploy midt i oprettelsen må ikke genindlæse siden under spilleren
  // (release-watch venter, til skærmen er væk).
  useReloadBlock(true, RELOAD_BLOCK_REASONS.BUSY);

  const activeIndex = steps.findIndex((step) => !step.done);
  const title = teamName ? t("teamSetup.title", { team: teamName }) : t("teamSetup.titleNoName");

  return (
    <div className="min-h-screen bg-cz-body flex flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="flex justify-center mb-6">
          <Wordmark className="h-5 w-auto" alt="" />
        </div>
        <section
          className="bg-cz-card border border-cz-border rounded-cz px-6 py-7"
          aria-labelledby="team-setup-title"
        >
          <h1 id="team-setup-title" className="text-cz-1 font-bold text-lg leading-tight text-center break-words">
            {title}
          </h1>
          <p className="text-cz-3 text-sm text-center mt-1">{t("teamSetup.subtitle")}</p>

          <ol className="mt-6 space-y-3" aria-live="polite">
            {steps.map((step, index) => {
              const state = step.done ? "done" : index === activeIndex ? "active" : "waiting";
              return (
                <li key={step.key} className="flex items-center gap-3 min-h-6" data-step={step.key} data-state={state}>
                  <StepMark state={state} />
                  <span className={`text-sm transition-colors duration-300 motion-reduce:transition-none ${step.done ? "text-cz-1" : "text-cz-3"}`}>
                    {stepLabel(t, step)}
                  </span>
                </li>
              );
            })}
          </ol>

          <p className="text-cz-3 text-xs text-center mt-6">{t("teamSetup.footnote")}</p>
        </section>
      </div>
    </div>
  );
}

function StepMark({ state }: { state: "done" | "active" | "waiting" }) {
  if (state === "done") {
    return (
      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-cz-pill bg-cz-accent text-cz-on-accent">
        <CheckIcon size={12} aria-hidden="true" />
      </span>
    );
  }
  if (state === "active") {
    return (
      <span
        aria-hidden="true"
        className="spinner inline-block h-5 w-5 shrink-0 animate-spin motion-reduce:animate-none rounded-cz-pill border-2"
      />
    );
  }
  return <span aria-hidden="true" className="inline-block h-5 w-5 shrink-0 rounded-cz-pill border border-cz-border" />;
}

function stepLabel(t: TFunction<"common">, step: TeamSetupStep): string {
  if (step.key === "riders" && step.done) {
    return t("teamSetup.steps.riders.done", { count: step.count ?? 0 });
  }
  return t(`teamSetup.steps.${step.key}.${step.done ? "done" : "pending"}`);
}
