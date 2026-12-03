import { badgeClass } from "./badgeStyles.js";

// #9065 — kittets ENE badge (anatomien står i badgeStyles.js og
// docs/design/DESIGN_SYSTEM.md). `icon` er et valgfrit stroke-ikon (12 px,
// aria-hidden); teksten er altid det, der bærer betydningen. `title` og
// `aria-label` kan sættes af kalderen, når den korte tekst har en længere
// forklaring (fx "On auction" → "Active auction").
/**
 * @param {{
 *   tone?: "neutral" | "info" | "success" | "warning" | "danger",
 *   icon?: import("react").ReactNode,
 *   className?: string,
 *   children?: import("react").ReactNode,
 *   [key: string]: any,
 * }} props
 */
export default function Badge({ tone = "neutral", icon = null, className = "", children, ...rest }) {
  return (
    <span className={`${badgeClass(tone)} ${className}`} {...rest}>
      {icon}
      {children}
    </span>
  );
}
