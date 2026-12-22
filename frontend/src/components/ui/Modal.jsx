import { forwardRef, useId } from "react";
import { WindowShell } from "./overlay/Dialog.tsx";
import { panelClass, backdropClass } from "./modalStyles.js";
import { XIcon } from "./icons/index.jsx";

// TASTE P4 (#3854): Bebas er standard for bagudkompatibilitet; dialoger med
// sentence case-titel sender `titleClassName` (fx StaffPanel).
const DEFAULT_TITLE_CLASS = "font-display text-2xl leading-none tracking-[.01em] text-cz-1";

// Presentational dialog-overflade. Genbruges af Modal (i portal) + kitchen-sink
// (statisk preview). Sætter IKKE selv role/aria-modal — det gør Modal via React
// Aria (#8737), der også kræver en <section>.
export const DialogSurface = forwardRef(
  /** @param {Record<string, any>} props @param {import("react").ForwardedRef<HTMLElement>} ref */
  function DialogSurface(
  { as: Element = "div", title, titleId, titleClassName = DEFAULT_TITLE_CLASS, description, footer, size = "md", onClose, closeLabel = "Close", className = "", children, ...rest },
  ref
) {
  return (
    <Element ref={ref} className={`relative cz-overlay-panel ${panelClass({ size })} ${className}`} {...rest}>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label={closeLabel}
          className="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-cz text-cz-3 transition-colors duration-150 hover:bg-cz-subtle hover:text-cz-1"
        >
          <XIcon size={18} />
        </button>
      )}
      {(title || description) && (
        <div className="border-b border-cz-border px-6 py-4 pe-12">
          {title && (
            <h2 id={titleId} className={titleClassName}>
              {title}
            </h2>
          )}
          {description && <p className="mt-1.5 text-sm text-cz-2">{description}</p>}
        </div>
      )}
      <div className="px-6 py-5 text-sm text-cz-1">{children}</div>
      {footer && (
        <div className="flex justify-end gap-2 border-t border-cz-border px-6 py-4">{footer}</div>
      )}
    </Element>
  );
});

/**
 * @param {{ open?: boolean, onClose?: () => void, title?: import("react").ReactNode, titleClassName?: string,
 *   description?: import("react").ReactNode, footer?: import("react").ReactNode, size?: string, closeLabel?: string,
 *   titleId?: string, ariaLabelledby?: string, ariaDescribedby?: string, children?: import("react").ReactNode }} props
 */
export default function Modal({
  open,
  onClose,
  title,
  titleClassName,
  description,
  footer,
  size = "md",
  closeLabel = "Close",
  titleId,
  // Eksplicit aria-labelledby for callers der renderer deres egen rige header i
  // children (emoji-portræt, status-ikon, rolle-label) i stedet for `title`-h2'en.
  // Overstyrer den afledte (title ? titleId : undefined) — bagudkompatibel.
  ariaLabelledby,
  // Id paa konsekvensteksten i en bekraeftelse, saa skaermlaeseren laeser den ved aabning.
  ariaDescribedby,
  children,
}) {
  // Eget id pr. vindue, så et vindue oven på et andet får sit eget navn.
  const generatedTitleId = useId();
  const headingId = titleId ?? generatedTitleId;
  if (!open) return null;
  return (
    <WindowShell
      onClose={onClose}
      overlayClassName="fixed inset-0 z-modal flex items-center justify-center p-4"
      backdropClassName={backdropClass()}
      aria-labelledby={ariaLabelledby ?? (title ? headingId : undefined)}
      aria-describedby={ariaDescribedby}
      renderPanel={({ children: body, ...panelProps }) => (
        <DialogSurface
          {...panelProps}
          as="section"
          aria-modal="true"
          data-cz-window=""
          title={title}
          titleId={headingId}
          titleClassName={titleClassName}
          description={description}
          footer={footer}
          size={size}
          onClose={onClose}
          closeLabel={closeLabel}
        >
          {body}
        </DialogSurface>
      )}
    >
      {children}
    </WindowShell>
  );
}
