/**
 * The drop-down of a multivalued lookup field (Allow Multiple Values), like Access's: a check box
 * for each choice, then OK and Cancel. Drawn at page level under its anchor so a grid can't clip it.
 */
import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";

export interface MultiOption {
  value: string;
  label: string;
}

/** The choices to show: the list, then any chosen values that aren't in it (still un-checkable). */
export function multiChoices(options: MultiOption[], checked: readonly string[]): MultiOption[] {
  const known = new Set(options.map((o) => o.value.toLowerCase()));
  return [...options, ...checked.filter((v) => !known.has(v.toLowerCase())).map((v) => ({ value: v, label: v }))];
}

/** What a multivalued value shows: each stored value as its label, separated by commas. */
export function multiLabels(values: readonly string[], options: MultiOption[]): string {
  const byValue = new Map(options.map((o) => [o.value.toLowerCase(), o.label]));
  return values.map((v) => byValue.get(v.toLowerCase()) ?? v).join(", ");
}

export function MultiValueList(props: {
  /** The element the list opens under (a datasheet cell's editor, a form's combo box). */
  anchor: React.RefObject<HTMLElement | null>;
  listRef?: React.RefObject<HTMLDivElement | null>;
  options: MultiOption[];
  checked: readonly string[];
  /** The highlighted choice (keyboard). */
  hi: number;
  loading?: boolean;
  onHover?: (i: number) => void;
  onToggle: (value: string) => void;
  onOk: () => void;
  onCancel: () => void;
}) {
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    const el = props.anchor.current?.closest("td") ?? props.anchor.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 8;
    setPos({ left: r.left, top: r.bottom, width: Math.max(r.width, 200), maxHeight: Math.max(150, Math.min(300, below)) });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    props.listRef?.current?.querySelectorAll(".combo-option")[props.hi]?.scrollIntoView({ block: "nearest" });
  }, [props.hi]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!pos) return null;
  const set = new Set(props.checked.map((v) => v.toLowerCase()));
  const choices = multiChoices(props.options, props.checked);
  return createPortal(
    <div
      ref={props.listRef}
      className="combo-list lookup-list multi-list"
      role="listbox"
      aria-multiselectable="true"
      style={{ position: "fixed", left: pos.left, top: pos.top, minWidth: pos.width, maxHeight: pos.maxHeight }}
      // Keep focus where it is, and don't let clicks reach the cell or control it's drawn for
      // (a portal's events still bubble through React's tree).
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="multi-options">
        {choices.map((o, i) => (
          <label key={o.value} role="option" aria-selected={set.has(o.value.toLowerCase())} className={`combo-option multi-option ${i === props.hi ? "highlight" : ""}`} onMouseEnter={() => props.onHover?.(i)}>
            <input type="checkbox" tabIndex={-1} checked={set.has(o.value.toLowerCase())} onChange={() => props.onToggle(o.value)} />
            <span>{o.label}</span>
          </label>
        ))}
        {!choices.length && <div className="combo-option muted">{props.loading ? "Loading…" : "(no items)"}</div>}
      </div>
      <div className="multi-buttons">
        <button tabIndex={-1} className="primary" onClick={props.onOk}>
          OK
        </button>
        <button tabIndex={-1} onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </div>,
    document.body,
  );
}
