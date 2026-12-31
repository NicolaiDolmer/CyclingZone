import { controlClass } from "./fieldStyles.js";
import { ChevronDownIcon } from "./icons/index.jsx";

export default function Select({ size = "md", error = false, className = "", children, ...rest }) {
  // #9447: skriften er 16 px paa beroeringsskaerme. Den lille vaelger staar tit paa linje
  // med tekst eller knapper, saa luften om pilen er mindre der; ellers ryger den ned paa
  // en ekstra linje (Kalender og Ungdomsloeb paa telefon).
  const small = size === "sm";
  return (
    <div className="relative">
      <select
        className={`${controlClass({ size, error })} appearance-none pr-9 ${small ? "pointer-coarse:pl-2 pointer-coarse:pr-6" : ""} ${className}`}
        aria-invalid={error || undefined}
        {...rest}
      >
        {children}
      </select>
      <ChevronDownIcon
        size={16}
        className={`pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-cz-3 ${small ? "pointer-coarse:right-1.5" : ""}`}
      />
    </div>
  );
}
