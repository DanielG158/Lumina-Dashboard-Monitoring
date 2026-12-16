import { useRef } from "react";

/**
 * A search that waits folded up as a magnifier with its "/" key beside it, and opens into a field when clicked,
 * focused (the "/" shortcut finds it) or holding text. Escape clears it and folds it away again.
 */
export function ExpandSearch({ value, onChange, placeholder, label, className = "" }: { value: string; onChange: (v: string) => void; placeholder: string; label: string; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <label className={`xsearch ${value ? "has" : ""} ${className}`} data-nodirty>
      <svg className="xsearch-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5" />
      </svg>
      <input
        ref={input}
        type="search"
        placeholder={placeholder}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key !== "Escape") return; e.preventDefault(); e.stopPropagation(); if (value) onChange(""); input.current?.blur(); }}
      />
      <kbd className="xsearch-key" aria-hidden="true">/</kbd>
    </label>
  );
}
