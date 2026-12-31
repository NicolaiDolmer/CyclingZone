import Tooltip from "./Tooltip.jsx";

// Et navn med prikket streg, der viser én kort forklaring ved hover, fokus og tryk (#8281).
// Trykfladen går ud over navnet (before), så den kan rammes på telefon uden at flytte rækken.
export default function HelpLabel({ label, help }: { label: string; help: string }) {
  return (
    <Tooltip label={help} dismissOnEscape id={undefined}>
      <button
        type="button"
        // Safari fokuserer ikke en knap ved tryk, og fokus er det, der åbner tooltippen.
        onClick={(event) => event.currentTarget.focus()}
        className="relative cursor-help rounded-cz text-start [font:inherit] [letter-spacing:inherit] [text-transform:inherit] underline decoration-cz-3 decoration-dotted underline-offset-4 before:absolute before:-inset-x-2 before:-top-3 before:-bottom-4 before:content-[''] [@media(pointer:fine)]:before:inset-0 focus-visible:outline-2 focus-visible:outline-cz-accent"
      >
        {label}
      </button>
    </Tooltip>
  );
}
