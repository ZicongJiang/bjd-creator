import { useEffect, useState } from 'react';

/** A number that applies on Enter or when the field loses focus. Anything outside the limits is dropped. */
export function MmField({ id, label, value, limits: [min, max], onApply, unit = 'mm' }: {
  id: string; label?: string; value: number; limits: readonly [number, number]; onApply: (value: number) => void; unit?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const apply = (): void => {
    const next = Number(text.replace(',', '.'));
    if (text.trim() === '' || !(next >= min && next <= max)) setText(String(value));
    else if (next !== value) onApply(next);
  };
  const input = (
    <input id={id} inputMode="decimal" value={text} title={`${min}–${max} ${unit}`} onChange={(e) => setText(e.target.value)}
      onBlur={apply} onKeyDown={(e) => { if (e.key === 'Enter') apply(); }} />
  );
  return label === undefined ? input : (
    <div className="control">
      <label htmlFor={id}>{label}</label>
      {input}
      <span>{unit}</span>
    </div>
  );
}
