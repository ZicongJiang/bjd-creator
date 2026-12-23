import { useEffect, useMemo, useRef, useState } from 'react';
import { createProject, parseProject, productionKey, serializeProject, type Project } from '../core/project';
import { writeBinaryStl } from '../core/stl';
import type { HeadCheck } from '../head/check';
import { HEAD_CONTROLS, HeadMesh, RANGE_MM, rigHeight, writeObj, type HeadRig, type HeadValues, type Side } from '../head/rig';
import { startJob } from '../production/client';
import { download } from './download';
import { useProjectHistory } from './history';
import { Viewer, type CameraName } from './viewer';

const CAMERAS: [CameraName, string][] = [['front', '正面'], ['three-quarter', '45°'], ['side', '侧面']];
const SIDES: [Side, string][] = [['L', '左'], ['R', '右']];
const SKIN = [0.66, 0.6, 0.54] as const;

function headProject(rig: HeadRig): Project {
  return { ...createProject('LOCAL-HEAD'), rig: { id: rig.id, heightMm: rig.defaultHeightMm }, view: { camera: 'three-quarter', projection: 'ortho' } };
}

function valuesOf(project: Project): HeadValues {
  const mm = (id: string, side: Side): number => (project.controls[`${id}_${side}`] ?? 0) * RANGE_MM;
  return Object.fromEntries(HEAD_CONTROLS.map(({ id }) => [id, { L: mm(id, 'L'), R: mm(id, 'R') }]));
}

export function HeadBench({ rig, onClose }: { rig: HeadRig; onClose: () => void }) {
  const initial = useMemo(() => headProject(rig), [rig]);
  const { project, edit, commit, undo, redo, canUndo, canRedo } = useProjectHistory(initial);
  const heightMm = project.rig!.heightMm;
  const values = useMemo(() => valuesOf(project), [project]);

  const cage = useMemo(() => new HeadMesh(rig, 0), [rig]);
  const skin = useMemo(() => new HeadMesh(rig, 2), [rig]);
  const unitHeight = useMemo(() => rigHeight(rig), [rig]);

  const host = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const [showCage, setShowCage] = useState(true);
  const [showWeights, setShowWeights] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [check, setCheck] = useState<{ key: string; result: HeadCheck } | null>(null);
  const [heightText, setHeightText] = useState(String(rig.defaultHeightMm));

  const key = productionKey(project);
  const current = check?.key === key ? check.result : null;

  useEffect(() => {
    const created = new Viewer(host.current!);
    created.initHead(skin.triangles, quadEdges(cage.quads), rig.defaultHeightMm);
    created.setCamera(initial.view.camera);
    viewer.current = created;
    return () => { viewer.current = null; created.dispose(); };
  }, [skin, cage, rig, initial]);

  useEffect(() => {
    setHeightText(String(heightMm));
    viewer.current?.setHeadHeight(heightMm);
  }, [heightMm]);

  const colors = useMemo(() => skinColors(skin, showWeights), [skin, showWeights]);
  useEffect(() => {
    const scale = heightMm / unitHeight;
    const shown = showOriginal ? {} : values;
    viewer.current?.updateHead(skin.deform(shown, scale), cage.deform(shown, scale), colors, showCage);
  }, [skin, cage, values, heightMm, unitHeight, colors, showCage, showOriginal]);

  const latest = useRef(values);
  latest.current = values;
  useEffect(() => {
    let stop: (() => void) | null = null;
    const timer = setTimeout(() => {
      stop = startJob({ mode: 'head', rig, values: latest.current, heightMm }, (reply) => {
        if (reply.type === 'head') setCheck({ key, result: reply.result });
        else if (reply.type === 'error') setMessage(`检查失败：${reply.message}`);
      });
    }, 250);
    return () => { clearTimeout(timer); stop?.(); };
  }, [key, rig, heightMm]);

  const setValue = (id: string, side: Side, mm: number): void => {
    const value = Math.max(-1, Math.min(1, mm / RANGE_MM));
    edit(`${id}:${side}`, (p) => ({
      ...p,
      controls: { ...p.controls, ...(p.symmetry ? { [`${id}_L`]: value, [`${id}_R`]: value } : { [`${id}_${side}`]: value }) },
    }));
  };
  const setSymmetry = (from: Side | null): void => {
    edit('symmetry', (p) => {
      if (from === null) return { ...p, symmetry: false };
      const controls = { ...p.controls };
      for (const { id } of HEAD_CONTROLS) controls[`${id}_${from === 'L' ? 'R' : 'L'}`] = controls[`${id}_${from}`] ?? 0;
      return { ...p, symmetry: true, controls };
    });
    commit();
  };
  const reset = (): void => {
    edit('reset', (p) => ({ ...p, controls: Object.fromEntries(Object.keys(p.controls).map((k) => [k, 0])) }));
    commit();
  };
  const applyHeight = (): void => {
    const value = Number(heightText.replace(',', '.'));
    if (!(value >= 10 && value <= 400)) { setHeightText(String(heightMm)); return; }
    edit('height', (p) => ({ ...p, rig: { ...p.rig!, heightMm: value } }));
    commit();
  };
  const importProject = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    try {
      const loaded = parseProject(await file.text());
      if (loaded.rig?.id !== rig.id) throw new Error('这个工程不属于当前头模');
      edit('import', () => loaded);
      commit();
      setMessage(null);
    } catch (cause) {
      setMessage(`导入失败：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  };

  const scale = heightMm / unitHeight;
  const exportFine = (type: 'obj' | 'stl'): void => {
    const mesh = skin.toTriMesh(values, scale);
    if (type === 'stl') download(`${rig.id}_fine.stl`, writeBinaryStl(mesh, rig.id), 'model/stl');
    else download(`${rig.id}_fine.obj`, writeObj(`${rig.id}_fine`, mesh.positions, mesh.indices, 3), 'text/plain');
  };
  const exportCage = (): void =>
    download(`${rig.id}_cage.obj`, writeObj(`${rig.id}_cage`, cage.deform(values, scale), cage.quads, 4), 'text/plain');

  const uneven = HEAD_CONTROLS.some(({ id }) => project.controls[`${id}_L`] !== project.controls[`${id}_R`]);
  const sides = project.symmetry ? ([['L', '']] as [Side, string][]) : SIDES;

  return (
    <div className="bench">
      <header>
        <strong>{rig.nameZh}</strong>
        <span className="tag">眉骨初版，外形待你确认</span>
        <span className="grow" />
        <input ref={fileInput} type="file" accept=".json" hidden data-testid="import-head-project"
          onChange={(e) => { void importProject(e.target.files?.[0]); e.target.value = ''; }} />
        <button onClick={onClose}>返回</button>
        <button onClick={() => fileInput.current?.click()}>导入工程</button>
        <button onClick={undo} disabled={!canUndo}>撤销</button>
        <button onClick={redo} disabled={!canRedo}>重做</button>
        <button className="primary" onClick={() => download(`${rig.id}.project.json`, serializeProject(project), 'application/json')}>保存工程</button>
      </header>

      <section className="stage">
        <div className="canvas" ref={host} />
        {current && !current.ok && <div className="clash" role="status">当前组合会穿模或翻面，请减小位移</div>}
        <footer>
          {CAMERAS.map(([name, label]) => (
            <button key={name} onClick={() => viewer.current?.setCamera(name)}>{label}</button>
          ))}
          <label><input type="checkbox" checked={showCage} onChange={(e) => setShowCage(e.target.checked)} /> 控制网格</label>
          <label><input type="checkbox" checked={showWeights} onChange={(e) => setShowWeights(e.target.checked)} /> 影响范围</label>
          <label><input type="checkbox" checked={showOriginal} onChange={(e) => setShowOriginal(e.target.checked)} /> 显示原始</label>
        </footer>
      </section>

      <aside>
        <h2>骨相 · 眉骨（mm）</h2>
        <div className="row">
          {project.symmetry ? (
            <button onClick={() => setSymmetry(null)}>分开调左右</button>
          ) : uneven ? (
            <>
              <button onClick={() => setSymmetry('L')}>用左侧对称</button>
              <button onClick={() => setSymmetry('R')}>用右侧对称</button>
            </>
          ) : (
            <button onClick={() => setSymmetry('L')}>左右联动</button>
          )}
          <button onClick={reset}>全部归零</button>
        </div>
        <p className="muted">左右以娃自身为准，正面看时左侧在画面右边。双击滑块归零。</p>
        {HEAD_CONTROLS.map((control) => sides.map(([side, name]) => {
          const id = `${control.id}_${side}`;
          const mm = values[control.id]![side];
          return (
            <div className="control" key={id}>
              <label htmlFor={id} title={control.hintZh}>{control.labelZh}{name}</label>
              <input id={id} type="range" min={-RANGE_MM} max={RANGE_MM} step={0.05} value={mm} title={control.hintZh}
                onChange={(e) => setValue(control.id, side, +e.target.value)}
                onPointerUp={commit} onKeyUp={commit} onBlur={commit}
                onDoubleClick={() => { setValue(control.id, side, 0); commit(); }} />
              <output data-testid={`mm-${id}`}>{mm > 0 ? '+' : ''}{mm.toFixed(2)}</output>
            </div>
          );
        }))}
        <p className="muted">正值：向上、向外、向前。数值是眉骨中心的移动距离，周围按权重递减。</p>

        <h2>实际尺寸</h2>
        <div className="control">
          <label htmlFor="height">面壳高度</label>
          <input id="height" inputMode="decimal" value={heightText} onChange={(e) => setHeightText(e.target.value)}
            onBlur={applyHeight} onKeyDown={(e) => { if (e.key === 'Enter') applyHeight(); }} />
          <span>mm</span>
        </div>
        <p className="muted">原文件没有单位，默认 {rig.defaultHeightMm} mm 是假设值。请改成下巴到面壳最高点的实测高度。</p>

        <h2>穿模检查</h2>
        {current ? (
          <div data-testid="head-check">
            <p className={current.ok ? 'ok' : 'warn'}>{current.ok ? '眉骨区域未发现穿模或翻面' : `发现 ${current.crossings} 处穿插、${current.folded} 个翻面`}</p>
            <p className="muted">最薄处 {current.wallMm.toFixed(2)} mm，原始 {current.baseWallMm.toFixed(2)} mm（{current.samples} 点抽样，未计入眼珠）</p>
          </div>
        ) : <p className="muted">检查中…</p>}

        <h2>导出</h2>
        <div className="row">
          <button className="primary" disabled={!current?.ok} onClick={() => exportFine('obj')}>精细 OBJ</button>
          <button disabled={!current?.ok} onClick={() => exportFine('stl')}>精细 STL</button>
          <button onClick={exportCage}>控制网格 OBJ</button>
        </div>
        <p className="muted">精细模型由控制网格细分得到，共 {(skin.triangles.length / 3).toLocaleString('zh-CN')} 个三角面。细分会把接缝等硬边变圆，暂时只适合看外形，不能用于试装。</p>
        {message && <p className="warn" role="alert">{message}</p>}
      </aside>
    </div>
  );
}

function quadEdges(quads: Uint32Array): Uint32Array {
  const lines: number[] = [];
  for (let i = 0; i < quads.length; i++) {
    const a = quads[i]!;
    const b = quads[i % 4 === 3 ? i - 3 : i + 1]!;
    // Neighbouring quads walk a shared edge in opposite directions.
    if (a < b) lines.push(a, b);
  }
  return new Uint32Array(lines);
}

/** Plain skin, or blue (0) through yellow to red (1) by total weight. */
function skinColors(mesh: HeadMesh, showWeights: boolean): Float32Array {
  const out = new Float32Array(mesh.count * 3);
  for (let v = 0; v < mesh.count; v++) out.set(SKIN, v * 3);
  if (!showWeights) return out;
  const regions = [...new Set(HEAD_CONTROLS.map((c) => c.region))];
  for (const v of mesh.moving) {
    const w = Math.min(1, regions.reduce((sum, r) => sum + mesh.weight(`${r}_L`, v) + mesh.weight(`${r}_R`, v), 0));
    const hot = w < 0.5 ? [0.1 + 1.6 * w, 0.35 + 0.8 * w, 0.8 - 1.5 * w] : [0.9, 0.75 - 1.4 * (w - 0.5), 0.05];
    const mix = Math.min(1, w * 8);
    out.set(SKIN.map((s, k) => s * (1 - mix) + hot[k]! * mix), v * 3);
  }
  return out;
}
