import type { HTMLAttributes, ReactNode } from "react";
import { badgeClass } from "./badgeStyles.js";

// #9065 — kittets ENE badge (anatomien står i badgeStyles.js og
// docs/design/DESIGN_SYSTEM.md). `icon` er et valgfrit stroke-ikon (12 px,
// aria-hidden); teksten er altid det, der bærer betydningen. `title` og
// `aria-label` kan sættes af kalderen, når den korte tekst har en længere
// forklaring (fx "On auction" → "Active auction").
export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger";

type BadgeProps = HTMLAttributes<HTMLSpanElement> & {
  tone?: BadgeTone;
  icon?: ReactNode;
  className?: string;
  children?: ReactNode;
};

export default function Badge({ tone = "neutral", icon = null, className = "", children, ...rest }: BadgeProps) {
  return (
    <span className={`${badgeClass(tone)} ${className}`} {...rest}>
      {icon}
      {children}
    </span>
  );
}
