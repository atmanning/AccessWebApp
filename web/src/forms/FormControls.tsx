/**
 * Draws one form control. The same component draws it in Form View (live, bound to the current
 * record) and in Design View (a picture of the control showing its Control Source), so what you
 * design is what you get.
 */
import "./forms.css";
import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { SubformDesign } from "./subform";
import { CalendarButton, DatePicker, type DatePickerHandle } from "../ui/DatePicker";
import { ImageDialog } from "../views/ImageDialog";
import { pictureIn } from "../ui/images";
import { fontStack, isMultiValued, joinMulti, splitMulti, type CellValue, type Field, type FormControl } from "../../../shared/model";
import { multiChoices, multiLabels, MultiValueList } from "../ui/MultiValueList";
import { editText, formatValue, isNumericType } from "../engine/values";
import { acceptsDateText } from "../ui/dateKeys";
import { useWorkspace } from "../workspace/context";

export interface ChoiceOption {
  value: string;
  label: string;
}

export interface RunProps {
  value: CellValue;
  field?: Field;
  /** The control's field isn't in the record source. */
  missing?: boolean;
  readOnly: boolean;
  isNew: boolean;
  error?: string | null;
  options?: ChoiceOption[];
  onCommit: (input: string | boolean) => void;
  onAction: () => void;
  buttonDisabled?: boolean;
  /** Image controls: where a picture is, and how to store a new one. */
  imageUrl?: (imageId: string) => string;
  uploadImage?: (file: Blob) => Promise<string>;
  /** What a subform shows (its related records). */
  content?: ReactNode;
  /** A label for a field that must be filled in (shown in red). */
  required?: boolean;
  /** A calculated control's result (Control Source "=…"), shown read-only. */
  display?: { text: string; error?: string; numeric?: boolean };
}

export { isRequiredField } from "../engine/values";
import { isRequiredField } from "../engine/values";

/** Font, colour and border properties as CSS. */
export function textStyle(c: FormControl): CSSProperties {
  const s: CSSProperties = {};
  if (c.fontSize) s.fontSize = c.fontSize;
  if (c.font) s.fontFamily = fontStack(c.font);
  if (c.bold) s.fontWeight = 600;
  if (c.italic) s.fontStyle = "italic";
  if (c.underline) s.textDecoration = "underline";
  if (c.align) s.textAlign = c.align;
  if (c.color) s.color = c.color;
  return s;
}
function boxStyle(c: FormControl): CSSProperties {
  const s: CSSProperties = {};
  if (c.backColor) s.background = c.backColor;
  else if (c.seeThrough) s.background = "transparent";
  if (c.borderColor) s.borderColor = c.borderColor;
  if (c.borderWidth !== undefined) {
    s.borderWidth = c.borderWidth;
    s.borderStyle = c.borderWidth ? "solid" : "none";
  }
  if (c.radius !== undefined) s.borderRadius = c.radius;
  return s;
}

export function FormControlView({ c, run, inputId, page, onPage }: { c: FormControl; run?: RunProps; inputId?: string; page?: number; onPage?: (i: number) => void }) {
  const design = !run;
  const ts = textStyle(c);
  const bs = boxStyle(c);

  switch (c.type) {
    case "tab": {
      const pages = c.pages?.length ? c.pages : ["Page 1"];
      const at = Math.min(page ?? 0, pages.length - 1);
      return (
        <div className="fc-tab">
          <div className="fc-tab-strip" role="tablist">
            {pages.map((p, i) => (
              <button
                key={i}
                type="button"
                role="tab"
                aria-selected={i === at}
                className={i === at ? "on" : ""}
                style={ts}
                onPointerDown={(e) => onPage && e.stopPropagation()}
                onClick={() => onPage?.(i)}
              >
                {p}
              </button>
            ))}
          </div>
          <div className="fc-tab-page" style={bs} />
        </div>
      );
    }
    case "subform": {
      const pos = c.labelPos ?? "top";
      return (
        <div className={`fc-subform ${pos === "left" ? "left" : ""}`}>
          {pos !== "none" && (
            <div className="fc-caption" style={pos === "left" ? { width: c.labelWidth ?? 110, flex: "none" } : undefined}>
              {c.label}
            </div>
          )}
          <div className="fc-subform-body">{design ? <SubformDesign c={c} /> : run!.content}</div>
        </div>
      );
    }
    case "label":
      return (
        <div
          className={`fc-label ${run?.required ? "required" : ""}`}
          title={run?.required ? "Required: this must be filled in" : undefined}
          style={{
            ...ts,
            ...bs,
            justifyContent: c.align === "center" ? "center" : c.align === "right" ? "flex-end" : undefined,
            // A one-line label (a title) stays on one line: Access's fonts are narrower than the web's.
            ...(c.h < (c.fontSize ?? 13) * 2.2 && !design ? { whiteSpace: "nowrap", overflow: "visible" } : {}),
          }}
        >
          {c.caption || (design ? <em className="fc-muted">(empty label)</em> : "")}
        </div>
      );
    case "rectangle":
      return <div className="fc-rect" style={bs} />;
    case "line":
      return <div className={`fc-line ${c.w >= c.h ? "h" : "v"}`} style={{ background: c.borderColor ?? c.color }} />;
    case "button": {
      const variant = c.variant && c.variant !== "switch" ? c.variant : "primary";
      return (
        <button
          type="button"
          className={`fc-button ${variant} ${c.transparent ? "transparent" : ""} ${c.seeThrough && !c.backColor ? "see-through" : ""}`}
          style={{ ...ts, ...bs }}
          tabIndex={design ? -1 : undefined}
          disabled={!design && run?.buttonDisabled}
          onClick={design ? undefined : run!.onAction}
          aria-label={c.picture && !c.caption ? c.name : undefined}
          title={c.picture && !c.caption ? c.name : undefined}
        >
          {c.picture && run?.imageUrl && <img className="fc-btn-pic" src={run.imageUrl(c.picture)} alt="" />}
          {c.caption || (c.picture || !design ? null : "Button")}
        </button>
      );
    }
    case "checkbox": {
      const checked = run ? run.value === true || run.value === 1 : false;
      const sw = c.variant === "switch";
      return (
        <label className={`fc-check ${sw ? "switch" : ""}`} style={ts}>
          <input
            id={inputId}
            type="checkbox"
            checked={checked}
            disabled={design || run!.readOnly}
            tabIndex={design ? -1 : undefined}
            onChange={(e) => run?.onCommit(e.target.checked)}
          />
          <span className="fc-check-box" aria-hidden="true" />
          <span className="fc-check-text">{c.caption ?? c.field ?? ""}</span>
          {run?.missing && <span className="fc-error-text"> #Name?</span>}
        </label>
      );
    }
    default:
      return <BoundControl c={c} run={run} ts={ts} bs={bs} inputId={inputId} />;
  }
}

/** Text, combo and list boxes: an input with its label above or beside it. */
function BoundControl({ c, run, ts, bs, inputId }: { c: FormControl; run?: RunProps; ts: CSSProperties; bs: CSSProperties; inputId?: string }) {
  const pos = c.labelPos ?? "top";
  const labelText = c.label ?? c.field ?? "";
  const label =
    pos === "none" ? null : (
      <label
        className={`fc-caption ${run && !run.readOnly && isRequiredField(run.field) ? "required" : ""}`}
        htmlFor={inputId}
        style={pos === "left" ? { width: c.labelWidth ?? 110, flex: "none" } : undefined}
        title={run && !run.readOnly && isRequiredField(run.field) ? "Required: this must be filled in" : undefined}
      >
        {labelText}
      </label>
    );
  return (
    <div className={`fc-bound ${pos === "left" ? "left" : ""} ${run?.error ? "has-error" : ""}`}>
      {label}
      <div className="fc-input-wrap">
        {run ? <LiveInput c={c} run={run} ts={ts} bs={bs} id={inputId} /> : <DesignInput c={c} ts={ts} bs={bs} />}
        {run?.error && <div className="fc-error">{run.error}</div>}
      </div>
    </div>
  );
}

function DesignPicture({ c, style }: { c: FormControl; style: CSSProperties }) {
  const ws = useWorkspace();
  return (
    <div className="fc-input fc-image design" style={style}>
      <img src={ws.imageUrl(c.picture!)} alt={c.name} />
    </div>
  );
}

function DesignInput({ c, ts, bs }: { c: FormControl; ts: CSSProperties; bs: CSSProperties }) {
  const src = c.field ? c.field : <em className="fc-muted">Unbound</em>;
  if (c.type === "image" && !c.field && c.picture) return <DesignPicture c={c} style={{ ...ts, ...bs }} />;
  if (c.type === "image") {
    return (
      <div className="fc-input fc-image design" style={{ ...ts, ...bs }}>
        <span className="fc-image-icon" aria-hidden="true">🖼</span>
        <span className="fc-src">{src}</span>
      </div>
    );
  }
  if (c.type === "listbox") {
    return (
      <div className="fc-input fc-list" style={{ ...ts, ...bs }}>
        <div className="fc-list-item">{src}</div>
      </div>
    );
  }
  return (
    <div className={`fc-input ${c.multiline ? "multi" : ""} ${c.type === "combobox" ? "combo" : ""}`} style={{ ...ts, ...bs }}>
      <span className="fc-src">{src}</span>
      {c.type === "combobox" && <span className="fc-caret" aria-hidden="true">▾</span>}
    </div>
  );
}

function LiveInput({ c, run, ts, bs, id }: { c: FormControl; run: RunProps; ts: CSSProperties; bs: CSSProperties; id?: string }) {
  const { field, value } = run;
  const style = { ...ts, ...bs };
  if (run.missing) return <div className="fc-input readonly fc-error-text" style={style}>#Name?</div>;
  if (run.display) {
    const d = run.display;
    return (
      <div id={id} className={`fc-input readonly calculated ${c.multiline ? "multi" : ""} ${d.numeric ? "num" : ""} ${d.error ? "fc-error-text" : ""}`} style={style} tabIndex={-1} title={d.error ?? c.field}>
        {d.text}
      </div>
    );
  }
  if (c.type === "image") return <ImageInput c={c} run={run} style={style} id={id} />;
  const num = isNumericType(field?.type) ? "num" : "";

  if ((c.type === "combobox" || c.type === "listbox") && isMultiValued(field)) {
    return <MultiInput c={c} run={run} style={style} id={id} />;
  }
  if (c.type === "combobox" || c.type === "listbox") {
    const current = value === null || value === undefined ? "" : String(value);
    const opts: ChoiceOption[] = run.options ?? [];
    const all = current && !opts.some((o) => o.value === current) ? [{ value: current, label: field ? formatValue(field, value) : current }, ...opts] : opts;
    if (c.type === "listbox") {
      return (
        <div className="fc-input fc-list" role="listbox" id={id} aria-readonly={run.readOnly} tabIndex={run.readOnly ? -1 : 0} style={style}>
          {all.map((o) => (
            <div
              key={o.value}
              role="option"
              aria-selected={o.value === current}
              className={`fc-list-item ${o.value === current ? "selected" : ""}`}
              onClick={() => !run.readOnly && o.value !== current && run.onCommit(o.value)}
            >
              {o.label || " "}
            </div>
          ))}
          {!all.length && <div className="fc-list-item fc-muted">(no items)</div>}
        </div>
      );
    }
    if (c.limitToList === false && !(c.displayColumn && c.displayColumn !== c.boundColumn) && !run.readOnly) return <FreeCombo id={id} style={style} current={current} options={all} onCommit={run.onCommit} />;
    return (
      <select id={id} className="fc-input combo" value={current} disabled={run.readOnly} style={style} onChange={(e) => run.onCommit(e.target.value)}>
        <option value="">{c.placeholder ?? ""}</option>
        {all.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  }

  if (run.readOnly || !field) {
    let text: ReactNode = formatValue(field, value);
    if (run.isNew && field?.type === "AutoNumber") text = <span className="fc-muted">(New)</span>;
    return (
      <div id={id} className={`fc-input readonly ${c.multiline ? "multi" : ""} ${num}`} style={style} tabIndex={-1}>
        {text}
      </div>
    );
  }
  const initial = editText(field, value);
  if (c.multiline) {
    return (
      <textarea
        id={id}
        className="fc-input multi"
        data-accepts-date="true"
        defaultValue={initial}
        placeholder={c.placeholder}
        style={style}
        onBlur={(e) => e.target.value !== initial && run.onCommit(e.target.value)}
      />
    );
  }
  if (field.type === "DateTime") return <DateInput c={c} run={run} style={style} id={id} initial={initial} label={c.label ?? field.name} />;
  return (
    <input
      id={id}
      className={`fc-input ${num}`}
      data-accepts-date={String(acceptsDateText(field.type))}
      defaultValue={initial}
      placeholder={c.placeholder}
      inputMode={isNumericType(field.type) ? "decimal" : undefined}
      enterKeyHint="next"
      style={style}
      onBlur={(e) => e.target.value !== initial && run.onCommit(e.target.value)}
    />
  );
}

/**
 * A combo box or list box bound to a field that allows multiple values: a list box shows a check box
 * for each choice; a combo box shows the chosen values and opens a check-box list with OK / Cancel.
 */
function MultiInput({ c, run, style, id }: { c: FormControl; run: RunProps; style: CSSProperties; id?: string }) {
  const opts: ChoiceOption[] = run.options ?? [];
  const order = opts.map((o) => o.value);
  const current = splitMulti(run.value, order);
  const [open, setOpen] = useState<string[] | null>(null);
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const has = (list: readonly string[], v: string) => list.some((x) => x.toLowerCase() === v.toLowerCase());
  const toggled = (list: string[], v: string) => (has(list, v) ? list.filter((x) => x.toLowerCase() !== v.toLowerCase()) : [...list, v]);
  const save = (list: string[]) => {
    const next = joinMulti(list, order);
    if (next !== joinMulti(current, order)) run.onCommit(next);
  };

  if (c.type === "listbox") {
    const choices = multiChoices(opts, current);
    return (
      <div className="fc-input fc-list" role="listbox" aria-multiselectable="true" id={id} aria-readonly={run.readOnly} tabIndex={run.readOnly ? -1 : 0} style={style}>
        {choices.map((o) => (
          <label key={o.value} role="option" aria-selected={has(current, o.value)} className="fc-list-item fc-check-item">
            <input type="checkbox" checked={has(current, o.value)} disabled={run.readOnly} onChange={() => save(toggled(current, o.value))} />
            <span>{o.label || " "}</span>
          </label>
        ))}
        {!choices.length && <div className="fc-list-item fc-muted">(no items)</div>}
      </div>
    );
  }
  const text = multiLabels(current, opts);
  if (run.readOnly) {
    return (
      <div id={id} className="fc-input readonly" style={style} tabIndex={-1}>
        {text}
      </div>
    );
  }
  const choices = open ? multiChoices(opts, open) : [];
  return (
    <div
      ref={box}
      id={id}
      className="fc-input combo fc-multi-combo"
      role="combobox"
      aria-expanded={!!open}
      tabIndex={0}
      style={style}
      title={text}
      onClick={() => (open ? setOpen(null) : (setOpen(current), setHi(0)))}
      onKeyDown={(e) => {
        if (!open && (e.key === "F4" || (e.altKey && e.key === "ArrowDown") || e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          setOpen(current);
          setHi(0);
        } else if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
          e.preventDefault();
          setHi((h) => Math.max(0, Math.min(choices.length - 1, h + (e.key === "ArrowDown" ? 1 : -1))));
        } else if (open && e.key === " ") {
          e.preventDefault();
          if (choices[hi]) setOpen(toggled(open, choices[hi].value));
        } else if (open && e.key === "Enter") {
          e.preventDefault();
          save(open);
          setOpen(null);
        } else if (open && e.key === "Escape") {
          e.preventDefault();
          setOpen(null);
        }
      }}
      onBlur={(e) => {
        if (open && !(e.relatedTarget instanceof Node && document.querySelector(".multi-list")?.contains(e.relatedTarget))) {
          save(open);
          setOpen(null);
        }
      }}
    >
      <span className="fc-multi-text">{text || c.placeholder || ""}</span>
      <span className="fc-caret" aria-hidden="true">
        ▾
      </span>
      {open && (
        <MultiValueList
          anchor={box}
          options={opts}
          checked={open}
          hi={hi}
          onHover={setHi}
          onToggle={(v) => setOpen(toggled(open, v))}
          onOk={() => {
            save(open);
            setOpen(null);
          }}
          onCancel={() => setOpen(null)}
        />
      )}
    </div>
  );
}

/**
 * A combo box that also takes a value that isn't in its list (Limit To List: No): type a new company, and
 * the list has it next time. The ▾ shows the whole list; typing narrows it.
 */
function FreeCombo({ id, style, current, options, onCommit }: { id?: string; style: CSSProperties; current: string; options: ChoiceOption[]; onCommit: (input: string) => void }) {
  const box = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState<null | { top: number; left: number; width: number; narrow: boolean }>(null);
  const [text, setText] = useState(() => options.find((o) => o.value === current)?.label ?? current);
  const [hi, setHi] = useState(-1);
  const q = text.trim().toLowerCase();
  const shown = open?.narrow && q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  const show = (narrow: boolean) => {
    const r = box.current?.getBoundingClientRect();
    if (r) setOpen({ top: r.bottom + 2, left: r.left, width: Math.max(r.width, 160), narrow });
    setHi(-1);
  };
  const commit = (t: string) => {
    const typed = t.trim();
    const match = options.find((o) => o.label.toLowerCase() === typed.toLowerCase() || o.value.toLowerCase() === typed.toLowerCase());
    const v = match ? match.value : typed;
    if (match) setText(match.label);
    if (v !== current) onCommit(v);
  };
  const pick = (o: ChoiceOption) => {
    setText(o.label);
    setOpen(null);
    if (o.value !== current) onCommit(o.value);
  };
  return (
    <div className="fc-free-combo">
      <input
        ref={box}
        id={id}
        className="fc-input combo"
        role="combobox"
        aria-expanded={!!open}
        aria-autocomplete="list"
        value={text}
        style={style}
        autoComplete="off"
        enterKeyHint="next"
        onChange={(e) => {
          setText(e.target.value);
          show(true);
        }}
        onBlur={() => {
          setOpen(null);
          commit(text);
        }}
        onKeyDown={(e) => {
          if ((e.key === "ArrowDown" && e.altKey) || e.key === "F4") {
            e.preventDefault();
            if (open) setOpen(null);
            else show(false);
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) show(false);
            setHi((h) => Math.max(0, Math.min(shown.length - 1, h + (e.key === "ArrowDown" ? 1 : -1))));
          } else if (e.key === "Enter" && open && shown[hi]) {
            e.preventDefault();
            pick(shown[hi]);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(null);
          }
        }}
      />
      <button
        type="button"
        className="fc-free-caret"
        tabIndex={-1}
        aria-label="Show the list"
        onMouseDown={(e) => {
          e.preventDefault();
          box.current?.focus();
          if (open) setOpen(null);
          else show(false);
        }}
      />
      {open && shown.length > 0 && (
        <div className="fc-free-list" role="listbox" style={{ top: open.top, left: open.left, width: open.width }}>
          {shown.map((o, i) => (
            <div
              key={o.value}
              role="option"
              aria-selected={o.value === current}
              className={`fc-list-item ${i === hi ? "hi" : ""} ${o.value === current ? "selected" : ""}`}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(o);
              }}
            >
              {o.label || "\u00a0"}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** A date text box with the drop-down calendar (the button, Alt+↓ or F4). */
function DateInput({ c, run, style, id, initial, label }: { c: FormControl; run: RunProps; style: CSSProperties; id?: string; initial: string; label: string }) {
  const box = useRef<HTMLInputElement>(null);
  const picker = useRef<DatePickerHandle>(null);
  const [open, setOpen] = useState(false);
  const put = (text: string) => {
    setOpen(false);
    if (box.current) box.current.value = text;
    if (text !== initial) run.onCommit(text);
  };
  return (
    <div className="fc-date">
      <input
        ref={box}
        id={id}
        className="fc-input"
        data-accepts-date="true"
        defaultValue={initial}
        placeholder={c.placeholder ?? "m/d/yyyy"}
        enterKeyHint="next"
        style={style}
        onKeyDown={(e) => {
          if (open && picker.current?.handleKey(e)) {
            e.stopPropagation();
            return;
          }
          if ((e.altKey && e.key === "ArrowDown") || e.key === "F4") {
            e.preventDefault();
            setOpen(true);
          }
        }}
        onBlur={(e) => e.target.value !== initial && run.onCommit(e.target.value)}
      />
      <CalendarButton label={label} onClick={() => setOpen((o) => !o)} />
      {open && <DatePicker ref={picker} anchor={box} value={box.current?.value ?? initial} onPick={put} onClear={() => put("")} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** An Image control: the record's picture; click it to view, replace or remove it. */
function ImageInput({ c, run, style, id }: { c: FormControl; run: RunProps; style: CSSProperties; id?: string }) {
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const imageId = run.value ? String(run.value) : null;
  const url = imageId && run.imageUrl ? run.imageUrl(imageId) : null;
  const canEdit = !run.readOnly && !!run.uploadImage;
  // A logo: just the picture.
  if (!c.field && c.picture) {
    return (
      <div id={id} className="fc-image fc-logo" style={style}>
        {url && <img src={url} alt="" />}
      </div>
    );
  }
  const put = async (file: Blob) => run.onCommit(await run.uploadImage!(file));
  return (
    <>
      <button
        type="button"
        id={id}
        className={`fc-input fc-image ${over ? "drop-over" : ""}`}
        style={style}
        title={canEdit ? "Click to view or change the picture, or drop an image file here" : "Click to view the picture"}
        onClick={() => (url || canEdit) && setOpen(true)}
        onDragOver={(e) => {
          if (!canEdit) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const f = canEdit ? pictureIn(e.dataTransfer.files) : null;
          if (f) put(f).catch(() => setOpen(true));
        }}
      >
        {url ? <img src={url} alt={c.label ?? c.field ?? "Picture"} /> : <span className="fc-muted">{canEdit ? "Add a picture" : "No picture"}</span>}
      </button>
      {open && (
        <ImageDialog
          title={c.label ?? c.field ?? "Picture"}
          url={url}
          canEdit={canEdit}
          onPick={async (file) => {
            await put(file);
            setOpen(false);
          }}
          onRemove={() => {
            run.onCommit("");
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
