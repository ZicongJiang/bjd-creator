import { useState } from 'react';
import type { StructureCheck, StructureResult } from '../head/build-structure';
import { DEFAULT_STRUCTURE, FILLET_MM, LATCH_CLEARANCE_MM, limits, STRUCTURE_LABELS, type Structure, type StructureKey } from '../head/structure';
import { MmField } from './MmField';

export const STRUCTURE_PANELS = [
  { id: 'eye', nameZh: '眼槽', open: false },
  { id: 'wall', nameZh: '壁厚', open: true },
  { id: 'cut', nameZh: '切割', open: true },
  { id: 'link', nameZh: '连接结构', open: true },
  { id: 'hook', nameZh: 'S勾卡槽', open: false },
] as const;
export type StructurePanelId = (typeof STRUCTURE_PANELS)[number]['id'];

const GROUPS = [['seat', '磁铁座', ['r2', 's']], ['slot', '磁铁槽', ['r1', 'h1', 'c1']], ['latch', '限位卡扣', ['h2', 'c2']]] as const;
const short = (x: number): string => String(+x.toFixed(2));

export const failed = (result: StructureResult, stage?: StructureCheck['stage']): StructureCheck[] =>
  result.checks.filter((c) => c.status === 'fail' && (!stage || c.stage === stage));

export function StructurePanel({ panel, onPanel, structure, result, error, onChange, onCommit }: {
  panel: StructurePanelId;
  onPanel: (panel: StructurePanelId) => void;
  structure: Structure;
  /** The finished result for the current parameters, or null while it is computed. */
  result: StructureResult | null;
  error: string | null;
  onChange: (change: Partial<Structure>) => void;
  onCommit: () => void;
}) {
  const [group, setGroup] = useState<(typeof GROUPS)[number]>(GROUPS[0]);
  const active = STRUCTURE_PANELS.find((p) => p.id === panel)!;
  const set = (change: Partial<Structure>): void => { onChange(change); onCommit(); };

  const field = (key: StructureKey) => {
    const { min, max } = limits(key, structure);
    const unit = key === 'tilt' ? '°' : 'mm';
    const by = (name: string, keys: StructureKey[]): string => (keys.length > 0 ? `，${name}由 ${keys.join('、')} 决定` : '');
    return (
      <div className="field" key={key}>
        <div className="control wide">
          <label htmlFor={`s-${key}`}>{STRUCTURE_LABELS[key]}</label>
          <input id={`s-${key}`} type="range" min={min.value} max={max.value} step={0.1} value={structure[key]} disabled={max.value <= min.value}
            onChange={(e) => onChange({ [key]: Math.round(+e.target.value * 100) / 100 })} onPointerUp={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
          <MmField id={`n-${key}`} value={structure[key]} limits={[min.value, max.value]} unit={unit} onApply={(value) => set({ [key]: value })} />
          <span>{unit}</span>
        </div>
        <small className="muted">范围 {short(min.value)} 到 {short(max.value)}{by('下限', min.by)}{by('上限', max.by)}</small>
      </div>
    );
  };
  const fixed = (label: string, value: number, note: string) => (
    <div className="control" key={label}><label title={note}>{label}</label><small className="muted">{note}</small><output>{short(value)} mm</output></div>
  );
  const restore = (keys: readonly StructureKey[]) => (
    <button onClick={() => set(Object.fromEntries(keys.map((k) => [k, DEFAULT_STRUCTURE[k]])))}>恢复默认值</button>
  );
  /** Defaults of one group can clash with changed values elsewhere. Say so instead of changing those too. */
  const blocked = (keys: readonly StructureKey[]): string[] => {
    const next = { ...structure, ...Object.fromEntries(keys.map((k) => [k, DEFAULT_STRUCTURE[k]])) };
    return [...new Set(keys.flatMap((k) => {
      const { min, max } = limits(k, next);
      return next[k] < min.value ? min.by : next[k] > max.value ? max.by : [];
    }))].filter((k) => !keys.includes(k));
  };
  const reset = (keys: readonly StructureKey[]) => {
    const by = blocked(keys);
    return by.length === 0 ? restore(keys) : <p className="muted">默认值与当前的 {by.join('、')} 冲突，请先恢复它们。</p>;
  };

  const cutOk = result !== null && failed(result, 'cut').length === 0;
  return (
    <>
      <nav className="categories" aria-label="结构分类">
        {STRUCTURE_PANELS.map((p) => (
          <button key={p.id} aria-pressed={p === active} onClick={() => onPanel(p.id)}>{p.nameZh}{!p.open && <small>未开放</small>}</button>
        ))}
      </nav>
      <section className="selection">
        <h2>{active.nameZh}</h2>
        {!active.open && <p className="muted">{active.nameZh}还没有实现。{active.id === 'eye' ? '目前保留原模型的眼睑和眼窝开口。' : '目前保留原模型颈部的开口。'}</p>}
        {active.id === 'wall' && (
          <>
            {(['a1', 'a2'] as const).map(field)}
            <p className="muted">左右和前后之间按表面朝向平滑过渡，头顶和颈部按前后壁厚。外表面不变。</p>
            {reset(['a1', 'a2'])}
          </>
        )}
        {active.id === 'cut' && (
          <>
            {(['offset', 'tilt'] as const).map(field)}
            <p className="muted">默认切面是原来面壳和后盖的分界，侧面看是一条直线。偏移向后盖一侧为正，倾斜抬高后缘为正。</p>
            <div className="row">
              {structure.confirmed
                ? <button onClick={() => set({ confirmed: false })}>取消确认</button>
                : <button className="primary" disabled={!cutOk} onClick={() => set({ confirmed: true })}>确认切割</button>}
              {reset(['offset', 'tilt'])}
            </div>
            <p className={structure.confirmed ? 'ok' : 'muted'}>{structure.confirmed ? '已确认，连接结构会随参数自动更新并重新检查。' : '切割检查全部通过后才能确认，确认后生成连接结构。'}</p>
          </>
        )}
        {active.id === 'link' && (
          <>
            <div className="row">
              {GROUPS.map((g) => <button key={g[0]} aria-pressed={g === group} onClick={() => setGroup(g)}>{g[1]}</button>)}
            </div>
            {!structure.confirmed && <p className="warn">先在「切割」里确认切割，才会生成连接结构。</p>}
            {group[2].map(field)}
            {group[0] === 'seat' && <p className="muted">前后各一个，中心在内壁与切割面的交点，由壁厚和切割位置决定。平滑度是与内壁融合的过渡宽度。</p>}
            {group[0] === 'slot' && fixed('槽半径', structure.r1 + structure.c1, 'r1 + c1')}
            {group[0] === 'slot' && fixed('槽深', structure.h1, '等于磁铁厚度')}
            {group[0] === 'latch' && (
              <>
                {fixed('凹面半径 r3', structure.r2, '面壳，等于 r2')}
                {fixed('凸面半径 r4', structure.r2 - structure.c2, '后盖，r2 − c2')}
                {fixed('凹槽深度', structure.h2 + LATCH_CLEARANCE_MM, `h2 + ${LATCH_CLEARANCE_MM}`)}
                {fixed('固定圆角 f', FILLET_MM, '凸面前端')}
              </>
            )}
            {reset(group[2])}
          </>
        )}
      </section>
      <section>
        <h2>结构检查</h2>
        <CheckList result={result} error={error} structure={structure} />
      </section>
    </>
  );
}

function CheckList({ result, error, structure }: { result: StructureResult | null; error: string | null; structure: Structure }) {
  if (error) return <p className="warn" role="status">生成失败：{error}</p>;
  if (!result) return <p className="muted" role="status">更新和检查中…</p>;
  const bad = failed(result);
  const thin = result.checks.filter((c) => c.status === 'warn');
  const row = (c: StructureCheck) => (
    <li key={c.id} className={c.status}>
      <span>{c.labelZh}</span><small>{c.measured}</small>
      {c.status !== 'pass' && <small>可调整：{c.by.map((k) => STRUCTURE_LABELS[k]).join('、')}</small>}
    </li>
  );
  return (
    <div data-testid="structure-check">
      <p className={bad.length > 0 ? 'warn' : 'ok'}>
        {bad.length > 0 ? `${bad.length} 项不合格，不能生产` : `${result.linked ? '切割和连接结构' : '切割'}检查没有不合格项`}{thin.length > 0 && `，${thin.length} 项壁厚提醒`}
      </p>
      {bad.length === 0 && <p className="muted">{structure.confirmed ? '' : '还没有连接结构。'}眼槽和 S勾卡槽未完成，整个头还不能投产。</p>}
      <ul>{[...bad, ...thin].map(row)}</ul>
      <details><summary>全部 {result.checks.length} 项</summary><ul>{result.checks.map(row)}</ul></details>
    </div>
  );
}
