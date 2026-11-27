"use client";

import { useState, type ReactNode } from "react";
import { useT } from "@/components/I18n";

/**
 * A button that asks "are you sure?" right where it is, instead of window.confirm
 * (blocked in app wrappers, where it returns false and the action silently does nothing).
 * First tap shows the question with Yes / Cancel; Yes runs the action.
 */
export function ConfirmButton({
  ask,
  onConfirm,
  skip = false,
  className,
  disabled,
  title,
  label,
  children,
}: {
  /** the question shown before the action runs */
  ask: string;
  onConfirm: () => void;
  /** run right away without asking (nothing to lose) */
  skip?: boolean;
  className?: string;
  disabled?: boolean;
  title?: string;
  /** aria-label of the first button */
  label?: string;
  children: ReactNode;
}) {
  const t = useT().confirm;
  const [asking, setAsking] = useState(false);
  if (asking) {
    return (
      <span className="confirm-ask" role="group" aria-label={ask}>
        <span>{ask}</span>
        <button
          type="button"
          className="btn sm danger"
          autoFocus
          onClick={() => {
            setAsking(false);
            onConfirm();
          }}
        >
          {t.yes}
        </button>
        <button type="button" className="link small" onClick={() => setAsking(false)}>
          {t.cancel}
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      className={className}
      disabled={disabled}
      title={title}
      aria-label={label}
      onClick={() => (skip ? onConfirm() : setAsking(true))}
    >
      {children}
    </button>
  );
}
