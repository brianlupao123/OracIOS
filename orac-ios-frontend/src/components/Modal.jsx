import React, { useId, useLayoutEffect, useRef } from "react";

const SIZES = {
  md: "max-w-md",
  lg: "max-w-lg",
  xl: "max-w-2xl",
  "3xl": "max-w-4xl",
};

// Batch 5.2: every Modal is a native <dialog> opened with showModal() by default (APG modal dialog
// pattern): role "dialog" and an accessible name from the title, focus moves inside, Escape closes
// through onClose, the rest of the page is inert, and focus goes back to the control that opened it.
// nativeDialog={false} keeps the old overlay <div> for a caller that cannot run in the top layer.
export default function Modal({ title, isOpen, onClose, children, size = "md", maxWidth, nativeDialog = true }) {
  const dialogRef = useRef(null);
  const returnFocusRef = useRef(null);
  const titleId = useId();
  const widthClass = maxWidth || SIZES[size] || SIZES.md;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!isOpen || !nativeDialog || !dialog) return;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      const back = returnFocusRef.current;
      // Return focus to the trigger unless the closing action already moved it somewhere useful.
      if (back && back.isConnected && (document.activeElement === document.body || !document.activeElement)) back.focus();
    };
  }, [isOpen, nativeDialog]);

  if (!isOpen) return null;

  const Container = nativeDialog ? "dialog" : "div";
  const containerProps = nativeDialog ? {
    ref: dialogRef,
    "aria-labelledby": titleId,
    onCancel: (event) => {
      // A nested dialog's Escape must close only that dialog: React passes "cancel" up the component
      // tree, so each dialog handles its own event and stops it there.
      event.preventDefault();
      event.stopPropagation();
      if (event.target !== event.currentTarget) return;
      onClose?.();
    },
    className: `m-auto w-[calc(100%-2rem)] ${widthClass} max-h-[calc(100dvh-2rem)] overflow-visible bg-transparent p-0 text-orac-text-primary backdrop:bg-black/40 backdrop:backdrop-blur-sm`
  } : {
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": titleId,
    className: "fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
  };

  return (
    <Container {...containerProps}>
      <div className={`w-full ${widthClass} animate-in fade-in zoom-in duration-200 overflow-hidden rounded-xl bg-orac-canvas shadow-2xl`}>
        <div className="flex items-center justify-between border-b border-orac-border-default bg-orac-surface px-6 py-4">
          <h3 id={titleId} className="text-lg font-semibold text-orac-text-primary">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close dialog" className="orac-control inline-flex w-11 items-center justify-center rounded-md text-orac-text-muted transition-colors hover:bg-orac-surface-muted hover:text-orac-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-orac-focus-ring">
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>
        <div className="max-h-[80vh] overflow-y-auto p-6">
          {children}
        </div>
      </div>
    </Container>
  );
}
