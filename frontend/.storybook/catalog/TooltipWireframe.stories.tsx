import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, InfoIcon, Tooltip } from "../../src/components/ui";
import { placeTooltip } from "../../src/components/ui/tooltipPlacement";

const meta = { title: "TASTE/Wireframes/Tooltip" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

// #9064. The example uses an existing help title and player glossary entry.
function Definition({ after }: { after: boolean }) {
  const { t } = useTranslation("help");
  const label = t("sections.dailytraining.formFatigue.title");
  const definition = t("sections.dailytraining.formFatigue.text").split(". ")[0] + ".";
  return (
    <div className="mx-auto max-w-lg pt-32">
      {after ? <DefinitionButton label={label} description={definition} />
        : <Tooltip label={definition} open><Button variant="secondary">{label}</Button></Tooltip>}
    </div>
  );
}

function DefinitionButton({ label, description }: { label: string; description: string }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  function hide() {
    clearTimeout(closeTimer.current);
    const bubble = tip.current;
    if (bubble?.matches(":popover-open")) bubble.hidePopover();
  }

  function show() {
    const button = trigger.current;
    const bubble = tip.current;
    if (!button || !bubble || bubble.matches(":popover-open")) return;

    bubble.style.visibility = "hidden";
    bubble.showPopover();
    const placement = placeTooltip(button.getBoundingClientRect(), "top", {
      width: bubble.offsetWidth,
      height: bubble.offsetHeight,
    }, { width: window.innerWidth, height: window.innerHeight });
    bubble.style.left = `${placement.left}px`;
    bubble.style.top = `${placement.top}px`;
    bubble.style.visibility = "visible";
  }

  return (
    <div className="inline-flex" onPointerEnter={() => clearTimeout(closeTimer.current)} onPointerLeave={() => {
      if (document.activeElement !== trigger.current) closeTimer.current = setTimeout(hide, 180);
    }}>
      <button ref={trigger} type="button" className="inline-flex min-h-11 items-center gap-2 rounded-cz border border-cz-border px-3 text-sm text-cz-1"
        aria-expanded={expanded} aria-controls={id} popoverTarget={id} popoverTargetAction="show"
        onClick={show} onFocus={show} onBlur={hide}
        onPointerEnter={(event) => { if (event.pointerType === "mouse") show(); }}>
        {label}<InfoIcon size={16} aria-hidden="true" />
      </button>
      <div id={id} ref={tip} role="tooltip" popover="auto"
        onToggle={(event) => setExpanded(event.currentTarget.matches(":popover-open"))}
        className="fixed inset-auto m-0 max-w-[min(16rem,calc(100vw-2rem))] rounded-cz border border-cz-border bg-cz-card px-3 py-2 text-sm text-cz-1">
        {description}
      </div>
    </div>
  );
}

export const Before: Story = { render: () => <Definition after={false} /> };
export const After: Story = { render: () => <Definition after /> };
