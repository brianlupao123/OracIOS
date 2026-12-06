import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import Button from "./ui/Button.jsx";

// One reusable searchable dropdown for the whole app. Use this instead of
// a plain <select> anywhere the option list is more than ~8 items or comes
// from live data (clients, catalog items, equipment tags, dispatch cards,
// users) so people can type to filter rather than scroll.
//
// options: [{ value, label, hint? }]
// This component only manages selection UI — it does not fetch data. Pass
// it whatever list you already loaded (e.g. from collections.list("clients")).
export default function SearchableSelect({
  options,
  value,
  onChange,
  placeholder = "Search...",
  emptyLabel = "No matches",
  // loading: list is being fetched (control is disabled and says so).
  loading = false,
  // footer: { label, onSelect } renders an action row under the list, for a permitted
  // "Request a new <thing>" path. Choosing it closes the list, returns focus to the control, then calls onSelect.
  footer,
  // unavailableLabel: shown when the saved value is no longer in options (for example an inactive record),
  // so an old record never silently appears empty.
  unavailableLabel = "Saved value (no longer available)",
  disabled = false,
  id,
  ariaLabel = placeholder,
  "aria-describedby": description,
  "aria-invalid": invalid,
  ariaDescribedBy = description
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const activeOptionRef = useRef(null);
  const generatedId = useId();
  const controlId = id || `searchable-select-${generatedId}`;
  const listboxId = `${controlId}-options`;

  const selected = options.find((o) => o.value === value);
  const unavailable = !selected && value !== undefined && value !== null && value !== "" && !loading;

  const filtered = useMemo(() => {
    if (!query.trim()) return options;
    const q = query.trim().toLowerCase();
    return options.filter(
      (o) => o.label.toLowerCase().includes(q) || (o.hint || "").toLowerCase().includes(q)
    );
  }, [options, query]);

  const activeOption = activeIndex >= 0 ? filtered[activeIndex] : undefined;
  const activeId = activeOption ? `${listboxId}-${activeIndex}` : undefined;

  function close(restoreFocus = false) {
    setOpen(false);
    setQuery("");
    setActiveIndex(-1);
    if (restoreFocus) triggerRef.current?.focus();
  }

  function select(option) {
    onChange(option.value);
    close(true);
  }

  useEffect(() => {
    function handleClickOutside(e) {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        close();
      }
    }
    document.addEventListener("pointerdown", handleClickOutside);
    return () => document.removeEventListener("pointerdown", handleClickOutside);
  }, []);

  useEffect(() => {
    activeOptionRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  useEffect(() => {
    if (disabled) close();
  }, [disabled]);

  return (
    <div ref={containerRef} className="relative" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) close();
    }}>
      <button
        ref={triggerRef}
        id={controlId}
        type="button"
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        onClick={() => open ? close() : setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex(event.key === "ArrowDown" ? 0 : options.length - 1);
            setOpen(true);
          }
        }}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={invalid}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        className="orac-control min-h-11 w-full flex items-center justify-between rounded border border-gray-300 px-3 py-2 text-base font-medium bg-white disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <span className={selected || unavailable ? "text-orac-slate" : "text-orac-border-strong"}>
          {loading ? "Loading…" : selected ? selected.label : unavailable ? unavailableLabel : placeholder}
        </span>
        <span className="text-orac-border-strong text-xs">▾</span>
      </button>

      {open && (
        <div className="absolute z-20 mt-1 w-full rounded-lg border border-gray-200 bg-white shadow-lg">
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={activeId}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(-1);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((index) => e.key === "ArrowDown"
                  ? Math.min(index + 1, filtered.length - 1)
                  : index <= 0 ? filtered.length - 1 : index - 1);
              } else if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                if (activeOption) select(activeOption);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                close(true);
              } else if (e.key === "Tab" && e.shiftKey) {
                e.preventDefault();
                close(true);
              }
            }}
            placeholder="Type to filter..."
            aria-label={`Filter ${ariaLabel}`}
            aria-describedby={ariaDescribedBy}
            className="orac-control w-full border-b border-gray-100 px-3 py-2 text-base outline-none"
          />
          {filtered.length === 0 && (
            <p role="status" className="px-3 py-2 text-sm text-orac-text-muted">{emptyLabel}</p>
          )}
          <div id={listboxId} role="listbox" aria-label={`${ariaLabel} options`} className="max-h-56 overflow-y-auto">
            {filtered.map((o, index) => (
              <button
                key={o.value}
                id={`${listboxId}-${index}`}
                ref={index === activeIndex ? activeOptionRef : undefined}
                type="button"
                tabIndex={-1}
                role="option"
                aria-selected={o.value === value}
                onClick={() => select(o)}
                className={`block w-full text-left px-3 py-3 text-base hover:bg-gray-50 ${
                  index === activeIndex
                    ? "bg-orac-blue/10 text-orac-slate ring-2 ring-inset ring-orac-blue"
                    : o.value === value ? "bg-orac-blue/10 text-orac-slate font-medium" : "text-gray-700"
                }`}
              >
                {o.label}
                {o.hint && <span className="block text-xs text-orac-text-muted">{o.hint}</span>}
              </button>
            ))}
          </div>
          {footer && (
            <div className="border-t-2 border-orac-border-default p-1">
              <Button type="button" variant="link" onClick={() => { close(true); footer.onSelect?.(); }} className="min-h-11 w-full justify-start px-2 text-left font-semibold">
                {footer.label}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
