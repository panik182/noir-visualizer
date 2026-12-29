import { type ReactNode, useEffect, useId, useMemo, useState } from 'react';

/* ------------------------------------------------------------------ layout */

export function Group({
  title,
  children,
  right,
  open: initial = true,
  collapsible = true,
}: {
  title: string;
  children: ReactNode;
  right?: ReactNode;
  open?: boolean;
  collapsible?: boolean;
}) {
  const [open, setOpen] = useState(initial);
  const shown = collapsible ? open : true;

  return (
    <section className="group">
      <div className="group-head">
        {collapsible ? (
          <button type="button" className="group-title" onClick={() => setOpen(o => !o)}>
            <span className={`chev ${shown ? 'open' : ''}`} aria-hidden />
            {title}
          </button>
        ) : (
          <span className="group-title static">{title}</span>
        )}
        {right}
      </div>
      {shown && <div className="group-body">{children}</div>}
    </section>
  );
}

export function Pair({ children }: { children: ReactNode }) {
  return <div className="pair">{children}</div>;
}

export function Row({ children }: { children: ReactNode }) {
  return <div className="btn-row">{children}</div>;
}

/* ------------------------------------------------------------------ inputs */

export function Range({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (v: number) => void;
}) {
  const id = useId();
  const clamp = (v: number) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min);

  return (
    <div className="ctl range">
      <label className="ctl-label" htmlFor={id}>
        {label}
      </label>
      <div className="range-row">
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={e => onChange(Number(e.target.value))}
        />
        <input
          className="num"
          type="number"
          min={min}
          max={max}
          step={step}
          value={Math.round(value * 100) / 100}
          onChange={e => onChange(clamp(Number(e.target.value)))}
        />
        {unit && <span className="unit">{unit}</span>}
      </div>
    </div>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label?: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="ctl">
      {label && <span className="ctl-label">{label}</span>}
      <div className="segmented" role="group">
        {options.map(o => (
          <button
            key={o.value}
            type="button"
            className={o.value === value ? 'on' : ''}
            aria-pressed={o.value === value}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Switch({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
  hint?: string;
}) {
  return (
    <label className="ctl switch">
      <span className="ctl-label">
        {label}
        {hint && <em>{hint}</em>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={value}
        onChange={e => onChange(e.target.checked)}
      />
      <span className="track" aria-hidden />
    </label>
  );
}

export function Swatch({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className="ctl swatch">
      <label className="ctl-label" htmlFor={id}>
        {label}
      </label>
      <div className="swatch-row">
        <input id={id} type="color" value={value} onChange={e => onChange(e.target.value)} />
        <input
          className="hex"
          value={value}
          spellCheck={false}
          onChange={e => onChange(e.target.value)}
        />
      </div>
    </div>
  );
}

export function Text({
  label,
  value,
  onChange,
  placeholder,
  multiline,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  multiline?: boolean;
}) {
  const id = useId();
  return (
    <div className="ctl">
      <label className="ctl-label" htmlFor={id}>
        {label}
      </label>
      {multiline ? (
        <textarea
          id={id}
          rows={2}
          value={value}
          placeholder={placeholder}
          onChange={e => onChange(e.target.value)}
        />
      ) : (
        <input
          id={id}
          value={value}
          placeholder={placeholder}
          onChange={e => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

export function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  const id = useId();
  return (
    <div className="ctl">
      <label className="ctl-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        value={String(value)}
        onChange={e => {
          const found = options.find(o => String(o.value) === e.target.value);
          if (found) onChange(found.value);
        }}
      >
        {options.map(o => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/* ------------------------------------------------------------------- fonte */

let cachedFonts: string[] | null = null;

/** Drops families the font engine cannot actually render. */
function usable(families: string[]) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return families;

  const probe = 'Handgloves 123 — ÁÊÇ';
  const widthWith = (family: string) => {
    ctx.font = `32px "${family}", monospace`;
    return ctx.measureText(probe).width;
  };
  ctx.font = '32px monospace';
  const baseline = ctx.measureText(probe).width;

  return families.filter(f => f === 'monospace' || widthWith(f) !== baseline);
}

export function useFonts() {
  const [fonts, setFonts] = useState<string[]>(cachedFonts ?? []);

  useEffect(() => {
    if (cachedFonts) return;
    window.noir.fonts.list().then(list => {
      cachedFonts = usable(list);
      setFonts(cachedFonts);
    });
  }, []);

  return fonts;
}

/** Free-text field backed by a native datalist, so 800+ families stay usable. */
export function FontField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = useId();
  const fonts = useFonts();
  const listId = `${id}-fonts`;

  const known = useMemo(() => new Set(fonts), [fonts]);
  const missing = fonts.length > 0 && !known.has(value);

  return (
    <div className="ctl">
      <label className="ctl-label" htmlFor={id}>
        {label}
        {missing && <em className="warn">não instalada</em>}
      </label>
      <input
        id={id}
        list={listId}
        value={value}
        spellCheck={false}
        style={{ fontFamily: `"${value}", sans-serif` }}
        onChange={e => onChange(e.target.value)}
      />
      <datalist id={listId}>
        {fonts.map(f => (
          <option key={f} value={f} />
        ))}
      </datalist>
    </div>
  );
}

/* -------------------------------------------------------------------- abas */

export function Tabs<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="tabs" role="tablist">
      {options.map(o => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          className={o.value === value ? 'on' : ''}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------- listas */

export function ItemList({
  items,
  selected,
  onSelect,
  onRemove,
  onMove,
  addLabel,
  onAdd,
  empty,
}: {
  items: { id: string; name: string; color?: string }[];
  selected: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, dir: -1 | 1) => void;
  addLabel: string;
  onAdd: () => void;
  empty?: string;
}) {
  return (
    <div className="item-list">
      {items.length === 0 && empty && <p className="hint">{empty}</p>}
      {items.map((item, i) => (
        <div key={item.id} className={`item ${selected === item.id ? 'on' : ''}`}>
          <button type="button" className="item-name" onClick={() => onSelect(item.id)}>
            {item.color && <i className="dot" style={{ background: item.color }} />}
            <span>{item.name}</span>
          </button>
          <div className="item-actions">
            <button
              type="button"
              title="Mover para cima"
              disabled={i === 0}
              onClick={() => onMove(item.id, -1)}
            >
              ↑
            </button>
            <button
              type="button"
              title="Mover para baixo"
              disabled={i === items.length - 1}
              onClick={() => onMove(item.id, 1)}
            >
              ↓
            </button>
            <button type="button" title="Remover" onClick={() => onRemove(item.id)}>
              ✕
            </button>
          </div>
        </div>
      ))}
      <button type="button" className="add" onClick={onAdd}>
        + {addLabel}
      </button>
    </div>
  );
}
