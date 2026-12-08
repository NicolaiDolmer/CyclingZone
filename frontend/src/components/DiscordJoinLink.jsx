import { DISCORD_INVITE_URL } from "../lib/externalLinks";
import { logEvent } from "../lib/logEvent.js"; // #5130
import { buttonClass } from "./ui/buttonStyles.js"; // #2761
import { ExternalLinkIcon } from "./ui/icons/index.jsx"; // #2761

// Discord-brand-glyf (officielt mærke). Inline her frem for i det delte
// ui/icons-sæt: en ekstern social-glyf hører ikke hjemme i det generiske
// ikon-bibliotek, og alle player-facing Discord-CTA'er deler så ét mærke.
function DiscordGlyph({ className = "" }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor" className={className}>
      <path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0991 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9554 2.4189-2.1568 2.4189Z" />
    </svg>
  );
}

// Persistent "Join Discord"-CTA mod community-serveren. Fire varianter:
//   "button"    → fuld-bredde Discord-blurple-knap (signup-success, #415)
//   "sidebar"   → kompakt rad der matcher nav-items i sidebar-footeren (#679)
//   "icon"      → lille ikon-only-link til en sekundær raekke/footer, hvor en
//                 fuld label ikke passer (#427/#5130: sidebar-footerraekken,
//                 ved siden af LanguageSwitcher — headeren selv baerer KUN
//                 wordmarket, jf. Layout.jsx's #671-kommentar).
//   "secondary" → sekundaer sm-knap inde i et kort (#2761: discord_welcome i
//                 indbakken). Hairline og aldrig guld, fordi viewets ene guld-
//                 knap tilhoerer siden, ikke et kort. Ingen Discord-glyf i
//                 knappen: kortets ikon-plads viser allerede maerket, og
//                 ExternalLinkIcon siger at den aabner en ny fane.
// Ekstern destination → <a target=_blank rel=noopener noreferrer>, ikke router-Link.
// `source` overstyrer maalingens kilde, saa et kald-sted kan skelnes fra de
// andre varianter (fx "notification_button" i indbakken).
export default function DiscordJoinLink({ variant = "button", label, className = "", onClick, source }) {
  // #5130: alle varianter maaler samme konvertering (dedupe sker ikke her
  // — det er en ren instrumentering, ikke idempotens-kilden for
  // indbakke-beskeden, som ligger i teams.discord_welcome_sent_at).
  const handleClick = (e) => {
    logEvent("discord_invite_clicked", { source: source ?? `discord_join_link_${variant}` });
    onClick?.(e);
  };

  if (variant === "secondary") {
    return (
      <a
        href={DISCORD_INVITE_URL}
        target="_blank"
        rel="noopener noreferrer"
        onClick={handleClick}
        className={`${buttonClass({ variant: "secondary", size: "sm" })} ${className}`}
      >
        <span>{label}</span>
        <ExternalLinkIcon size={14} aria-hidden="true" />
      </a>
    );
  }

  if (variant === "icon") {
    return (
      <a
        href={DISCORD_INVITE_URL}
        target="_blank"
        rel="noopener noreferrer"
        onClick={handleClick}
        aria-label={label}
        title={label}
        className={`inline-flex items-center justify-center w-7 h-7 rounded-cz text-cz-sidebar-3 transition-colors hover:bg-cz-sidebar-hover hover:text-cz-discord ${className}`}
      >
        <DiscordGlyph className="h-4 w-4" />
      </a>
    );
  }
  if (variant === "sidebar") {
    return (
      <a
        href={DISCORD_INVITE_URL}
        target="_blank"
        rel="noopener noreferrer"
        onClick={handleClick}
        className={`group mx-2 flex items-center gap-2.5 rounded-cz px-3 py-2 text-[13px] sentence:pointer-coarse:min-h-11 text-cz-sidebar-2 transition-colors hover:bg-cz-sidebar-hover hover:text-cz-discord ${className}`}
      >
        <DiscordGlyph className="h-4 w-4 shrink-0 text-cz-discord" />
        <span className="truncate">{label}</span>
      </a>
    );
  }
  return (
    <a
      href={DISCORD_INVITE_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={handleClick}
      className={`inline-flex w-full items-center justify-center gap-2 rounded-cz bg-cz-discord px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-cz-discord-hover ${className}`}
    >
      <DiscordGlyph className="h-4 w-4" />
      <span>{label}</span>
    </a>
  );
}
