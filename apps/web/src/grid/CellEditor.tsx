import { useId, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { isNumericColumn, type ColumnDef } from "@tessera/grid";

type CellEditorProps = {
  def: ColumnDef;
  text: string;
  error: string | null;
  /** Something to know that isn't a mistake, e.g. someone else editing the same cell. */
  notice: string | null;
  /** Accessible name, e.g. "Amount, row 12". */
  label: string;
  top: number;
  left: number;
  width: number;
  height: number;
  /** The right edge the editor must stay inside. */
  limit: number;
  onChange: (text: string) => void;
  /** Saves and optionally moves; returns false when the text isn't valid. */
  onCommit: (move?: { rows: number; cols: number }) => boolean;
  onCancel: () => void;
  onBlur: () => void;
};

/**
 * The text box that appears over a cell while it is being edited. Enter saves and
 * moves down (Shift+Enter up), Tab saves and moves right (Shift+Tab left), Escape
 * cancels. List columns suggest their allowed values. Text starting with = is a
 * formula: shown left-aligned in a wider box.
 */
export function CellEditor({ def, text, error, notice, label, top, left, width, height, limit, onChange, onCommit, onCancel, onBlur }: CellEditorProps) {
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const formula = text.trimStart().startsWith("=");
  const boxWidth = Math.max(width, formula ? 360 : 140);

  useLayoutEffect(() => {
    const el = input.current!;
    el.focus({ preventScroll: true });
    // Caret at the end, as in spreadsheets, whether the edit started from F2 or from typing.
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      onCommit({ rows: event.shiftKey ? -1 : 1, cols: 0 });
    } else if (event.key === "Tab") {
      event.preventDefault();
      onCommit({ rows: 0, cols: event.shiftKey ? -1 : 1 });
    } else if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    }
  };

  return (
    <div
      className="absolute z-20"
      // Formulas get room to be read; values keep to (about) the cell.
      style={{ top, left: Math.max(0, Math.min(left, limit - boxWidth)), width: boxWidth }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <input
        ref={input}
        value={text}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={[error && `${id}-error`, notice && `${id}-notice`].filter(Boolean).join(" ") || undefined}
        list={def.options && !formula ? `${id}-options` : undefined}
        spellCheck={false}
        autoComplete="off"
        className={`w-full rounded-sm bg-white px-3 text-sm text-slate-900 shadow-lg outline-2 -outline-offset-2 ${
          error ? "outline-rose-500" : "outline-indigo-600"
        } ${formula ? "font-mono text-[13px]" : isNumericColumn(def) ? "text-right tabular-nums" : ""}`}
        style={{ height }}
      />
      {def.options && (
        <datalist id={`${id}-options`}>
          {def.options.map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
      )}
      {notice && (
        <p id={`${id}-notice`} className="mt-1 w-max max-w-80 rounded-md bg-amber-100 px-2 py-1 text-xs text-amber-950 shadow-lg ring-1 ring-amber-300">
          {notice}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="mt-1 w-max max-w-80 rounded-md bg-rose-600 px-2 py-1 text-xs text-white shadow-lg">
          {error}
        </p>
      )}
    </div>
  );
}
