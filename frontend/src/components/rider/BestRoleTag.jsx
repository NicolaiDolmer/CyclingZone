import { useTranslation } from "react-i18next";
import { riderBestRole } from "../../lib/riderRating.js";

// #5435 (D-049, spec §2): rollenavnet ved rating-tallet — "54 Climb" i en
// tabel, "54 Climber" på et kort. Tallet ER hans rating i den rolle, så de to
// hører sammen og står altid lige ved siden af hinanden.
//
// Props:
//   rider   rytter-objekt med fladede evner (samme som riderOverallRating får)
//   role    rolle-nøgle, hvis kaldet allerede kender den (springer beregningen over)
//   variant "short" (tabel-rækker, riderTypes.short.*) | "full" (kort, riderTypes.types.*)
//
// #5435 opfølgning 3 (ejer 22/9, screenshot af Mit hold): den nye visning gav
// forskudte rating-plader fra række til række, fordi plade+chip lå i én
// inline-flex boks hvis TOTALBREDDE varierede med chip-tekstens længde
// ("Punch" vs. "Klatrer" vs. "ITT") — og den boks stod flush mod cellens
// kant (numeriske kolonner er højre-/centerstillede). Kortere chip-tekst gav
// en smallere boks, som så flush-positionen flyttede pladen med sig.
// Fix: chippen står i en FAST bredde-plads (CHIP_SLOT_WIDTH), venstrestillet
// på sm+ / centreret på mobil (chippen under pladen). Pladsen er sat til at
// rumme den bredeste label i BÅDE sprog (riderTypes.json, målt: short.* max
// 7 tegn — "Rouleur"/"Cobbles"(EN)/"Klatrer"/"Brosten"(DA); types.* max 19
// tegn — "Cobbles specialist"(EN)), plus chippens egen polstring, så selv den
// bredeste label ikke presser rummet ud. Bredden er dermed KONSTANT for alle
// rækker → totalbredden af plade+plads bliver konstant → pladen lander samme
// sted, uanset hvilken rolle rækken viser.
const CHIP_SLOT_WIDTH = {
  short: "calc(7ch + 0.75rem)", // riderTypes.json short.* (px-1.5 = 0.75rem polstring)
  full: "calc(19ch + 1rem)", // riderTypes.json types.* (px-2 = 1rem polstring)
};

export function WithBestRole({ children, rider = null, role = null, variant = "short", className = "" }) {
  return (
    <span className={`inline-flex flex-col sm:flex-row items-center gap-0.5 sm:gap-1.5 ${className}`}>
      {children}
      {/* #8278 (rettelse 1): på mobil står chippen UNDER pladen, og pladsens
          `ch` blev regnet i cellens text-sm, ikke chippens text-3xs. Det gjorde
          pladsen 69 px og Rating-kolonnen 85 px, som navnet betalte for.
          `max-sm:text-3xs` regner pladsen i chippens egen skriftstørrelse
          (ca. 55 px); desktop er uændret. */}
      <span
        className="inline-flex justify-center sm:justify-start max-sm:text-3xs"
        style={{ minWidth: CHIP_SLOT_WIDTH[variant] || CHIP_SLOT_WIDTH.short }}
      >
        <BestRoleTag rider={rider} role={role} variant={variant} />
      </span>
    </span>
  );
}

// #5435 opfølgning (ejer 22/9, efter PR #5501): badget skal se ud som
// RiderTypeBadge (samme chip-anatomi — TASTE §"Fire prioritetssignaler",
// alle piller på fladen skal have samme form), men i en NEUTRAL farve så det
// aldrig kan forveksles med det guld-farvede naturlig-rolle-badge. Guld er
// rationeret til RiderTypeBadge alene.
export default function BestRoleTag({ rider = null, role = null, variant = "short", appearance = "badge", className = "", testId = null }) {
  const { t } = useTranslation("riderTypes");
  const key = role ?? riderBestRole(rider ?? {}).role;
  if (!key) return null;
  const full = t(`types.${key}`);
  const text = variant === "short" ? "text-3xs" : "text-xs";
  const pad = variant === "short" ? "px-1.5 py-0.5" : "px-2 py-1";
  // #8281: i profilens top er begge roller almindelig tekst, så de er skrevet på samme måde.
  const look = appearance === "text"
    ? "text-sm font-normal text-cz-2 whitespace-nowrap"
    : `inline-flex items-center rounded-cz font-medium leading-none whitespace-nowrap bg-cz-2/10 text-cz-2 ${text} ${pad}`;
  return (
    <span
      className={`${look} ${className}`}
      title={t("bestRole.title", { role: full })}
      data-best-role={key}
      {...(testId ? { "data-testid": testId } : {})}
    >
      {variant === "short" ? t(`short.${key}`) : full}
    </span>
  );
}
