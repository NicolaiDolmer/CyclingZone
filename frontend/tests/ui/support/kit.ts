// #9085 · Typede indgange til de kit-primitiver prøverne tegner direkte.
// Primitiverne i src/components/ui er .jsx uden egne typer, så TS udleder deres
// props af standardværdierne (samme greb som src/components/squad/squadUi.ts).
import type { ComponentType, ReactNode } from "react";
import EmptyStateJs from "../../../src/components/ui/EmptyState.jsx";
import ErrorStateJs from "../../../src/components/ui/ErrorState.jsx";
import ModalJs from "../../../src/components/ui/Modal.jsx";

export interface EmptyStateProps { icon?: ReactNode; title: ReactNode; description?: ReactNode; action?: ReactNode; className?: string }
export interface ErrorStateProps { title?: ReactNode; description?: ReactNode; action?: ReactNode; className?: string }
export interface ModalProps {
  open?: boolean;
  onClose?: () => void;
  title?: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  size?: string;
  closeLabel?: string;
  titleId?: string;
  ariaLabelledby?: string;
  children?: ReactNode;
}

export const EmptyState = EmptyStateJs as unknown as ComponentType<EmptyStateProps>;
export const ErrorState = ErrorStateJs as unknown as ComponentType<ErrorStateProps>;
export const Modal = ModalJs as unknown as ComponentType<ModalProps>;
