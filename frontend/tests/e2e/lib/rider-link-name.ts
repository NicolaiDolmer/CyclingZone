// #7947 (spor 9, WCAG 2.5.3): RiderNameCell's link name starts with the visible text. When the
// name is shortened on a narrow screen ("A. Pedersen"), the name is "A. Pedersen (Ada Pedersen)";
// with the full name visible it is just "Ada Pedersen". This matcher accepts exactly those two
// forms, so a spec finds the same rider link on computer and phone without matching other links.

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Link name for a rider: the full name, or "<shown> (<full name>)". */
export function riderLinkName(fullName: string): RegExp {
  const full = escapeRegExp(fullName);
  return new RegExp(`^(?:${full}|[^()]+ \\(${full}\\))$`);
}
