// #2644 del 2 (ejer-godkendt mockup, 18/7): targeting-valg-kort — radio-adfaerd,
// et valgt ad gangen. Native radio (sr-only) under en styled <label> for a11y/
// keyboard uden at give afkald paa kort-visuallet. Delt af den gamle formular og
// v2-arket (#9119).
type Props = {
  id: string;
  name: string;
  title: string;
  subtitle: string;
  recommended?: boolean;
  recommendedLabel?: string;
  selected: boolean;
  onSelect: () => void;
};

export default function TargetPoolCard({ id, name, title, subtitle, recommended = false, recommendedLabel = "", selected, onSelect }: Props) {
  return (
    <label
      htmlFor={id}
      className={`flex-1 min-w-[150px] cursor-pointer rounded-cz border-2 px-3 py-2.5 transition-colors ${
        selected ? "border-cz-1 bg-cz-subtle" : "border-cz-border bg-cz-card hover:border-cz-3"
      }`}
    >
      <input type="radio" id={id} name={name} className="sr-only" checked={selected} onChange={onSelect} />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold leading-tight text-cz-1">{title}</span>
        {recommended && (
          <span className="text-3xs font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-cz-pill shrink-0 bg-cz-accent text-cz-on-accent">
            {recommendedLabel}
          </span>
        )}
      </div>
      <p className="text-cz-3 text-2xs mt-1.5 mb-0 leading-snug">{subtitle}</p>
    </label>
  );
}
