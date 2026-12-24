import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { createProject, parseProject, productionKey, serializeProject, type Project } from '../core/project';
import { writeBinaryStl } from '../core/stl';
import { cutPlane, type StructureResult } from '../head/build-structure';
import { FLAT_MM, type HeadCheck } from '../head/check';
import { defaultRegions, RegionField, regionsError, type RegionSet } from '../head/field';
import { MAX_HALF, MIN_HALF, moveEnd, setStraight, type ControlLines } from '../head/lines';
import {
  CATEGORIES, deform, EXPORT_LEVEL, HEAD_CONTROLS, HeadModel, headScale, isOpenRegion, MAX_STRETCH, MIN_STRETCH, NO_STRETCH, parseRig,
  pointAt, RANGE_MM, scaled, toCage, toLevel, WHOLE, writeObj, type Anchor, type HeadMesh, type HeadRig, type HeadValues, type Side, type Stretch, type Weights,
} from '../head/rig';
import { DEFAULT_STRUCTURE, structureError, type Structure } from '../head/structure';
import { startJob, StructureClient } from '../production/client';
import { download } from './download';
import { useProjectHistory } from './history';
import { MmField } from './MmField';
import { failed, StructurePanel, type StructurePanelId } from './StructurePanel';
import { SKIN, Viewer, type CameraName, type Handle } from './viewer';

const CAMERAS: [CameraName, string][] = [['front', '正面'], ['side', '侧面'], ['three-quarter', '45°'], ['back', '后面']];
const SIDES: [Side, string][] = [['L', '左'], ['R', '右']];
/** Subdivision steps of the preview. */
const PRECISIONS: [number, string][] = [[1, '低'], [2, '标准'], [3, '高']];
const LINES = [['h', '横线', '#0b3d91', '横向'], ['v', '竖线', '#8a1c7c', '纵向']] as const;
const STRETCH: [keyof Stretch, string, string][] = [['length', '长度', '上下'], ['width', '宽度', '左右'], ['depth', '深度', '前后']];

function headProject(model: HeadModel): Project {
  const { id, defaultHeightMm: heightMm } = model.rig;
  return { ...createProject('LOCAL-HEAD'), rig: { id, heightMm, regions: defaultRegions(model), stretch: NO_STRETCH, structure: DEFAULT_STRUCTURE }, view: { camera: 'three-quarter', projection: 'ortho' } };
}

function valuesOf(project: Project): HeadValues {
  const mm = (id: string, side: Side): number => (project.controls[`${id}_${side}`] ?? 0) * RANGE_MM;
  return Object.fromEntries(HEAD_CONTROLS.map(({ id }) => [id, { L: mm(id, 'L'), R: mm(id, 'R') }]));
}

export function HeadBench({ rig, onOpenRig }: { rig: HeadRig; onOpenRig: (rig: HeadRig) => void }) {
  const model = useMemo(() => new HeadModel(rig), [rig]);
  const field = useMemo(() => new RegionField(model), [model]);
  const initial = useMemo(() => headProject(model), [model]);
  const { project, edit, commit, undo, redo, canUndo, canRedo } = useProjectHistory(initial);
  const { heightMm } = project.rig!;
  const regions = project.rig!.regions!;
  const stretch = project.rig!.stretch!;
  const structure = project.rig!.structure!;
  const values = useMemo(() => valuesOf(project), [project]);

  const [precision, setPrecision] = useState(EXPORT_LEVEL);
  const cage = model.mesh(0);
  const skin = model.mesh(precision);
  const cap = model.cap?.mesh(precision) ?? null;
  const weights = useMemo(() => field.weights(regions, precision), [field, regions, precision]);
  const scale = useMemo(() => headScale(rig, heightMm, stretch), [rig, heightMm, stretch]);
  /** The structure needs both parts and their outer skin. Packages without them can only be sculpted. */
  const canBuild = !!(rig.interface && rig.outer && rig.cap?.outer);
  const [tab, setTab] = useState<'sculpt' | 'structure'>('sculpt');
  const [panel, setPanel] = useState<StructurePanelId>('wall');
  const plane = useMemo(() => (canBuild ? cutPlane(model, scale, structure) : null), [canBuild, model, scale, structure]);
  /** Way the cap comes off: square to the cut, or as the original parts allow, stretched with the head. */
  const open = useMemo((): [number, number, number] => {
    if (tab === 'structure' && plane) return plane.axis;
    const way = (rig.cap?.open ?? [0, 1, 0]).map((x, k) => x * scale[k]!);
    return way.map((x) => x / Math.hypot(...way)) as [number, number, number];
  }, [rig, scale, tab, plane]);
  const box = useMemo(() => unitBox(model), [model]);
  const [explode, setExplode] = useState(0);
  const explodeRef = useRef(explode);
  explodeRef.current = explode;
  const openRef = useRef(open);
  openRef.current = open;

  const host = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const [category, setCategory] = useState(CATEGORIES[1]!);
  const [region, setRegion] = useState(CATEGORIES[1]!.regions[0]);
  const [showCage, setShowCage] = useState(false);
  const [showLines, setShowLines] = useState(true);
  const [showOriginal, setShowOriginal] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [check, setCheck] = useState<{ key: string; result: HeadCheck } | null>(null);

  /** The structure does not change the shape, so the shape check does not depend on it. */
  const key = productionKey({ ...project, rig: { ...project.rig!, structure: undefined } });
  const current = check?.key === key ? check.result : null;

  useEffect(() => {
    const created = new Viewer(host.current!);
    created.setCamera(initial.view.camera);
    viewer.current = created;
    return () => { viewer.current = null; created.dispose(); };
  }, [initial]);

  useEffect(() => {
    viewer.current?.initHead(skin, cap, cageLines(cage, skin), model.cap && cap && cageLines(model.cap.mesh(0), cap));
    viewer.current?.explodeHead(explodeRef.current, openRef.current);
  }, [skin, cage, cap, model]);
  useEffect(() => viewer.current?.explodeHead(explode, open), [explode, open]);

  useEffect(() => {
    viewer.current?.setHeadHeight(heightMm);
  }, [heightMm]);

  const activeRegion = tab === 'sculpt' && region && isOpenRegion(region.id) ? region : null;
  const colors = useMemo(() => skinColors(skin, showLines && activeRegion ? weights : null), [skin, weights, showLines, activeRegion]);
  const positions = useMemo(
    () => deform(skin, showOriginal ? {} : values, scale, weights),
    [skin, values, scale, weights, showOriginal],
  );
  const capPositions = useMemo(() => cap && scaled(cap, scale), [cap, scale]);
  useEffect(() => {
    viewer.current?.updateHead(positions, capPositions, colors, showCage, box.length * scale[2]);
  }, [positions, capPositions, colors, showCage, box, scale]);

  /** Lines as surface points. They only change with the lines, not with the sliders. */
  const traces = useMemo(() => (activeRegion && showLines ? SIDES : []).flatMap(([side, sideName]) => {
    const lines = regions[`${activeRegion!.id}_${side}`]!;
    return LINES.map(([which, name, color]) => ({ side, sideName, which, name, color, points: field.trace(lines, side, which, 24) }));
  }), [field, regions, activeRegion, showLines]);
  useEffect(() => {
    const place = (at: Anchor): [number, number, number] => pointAt(skin, positions, at);
    const handles: Handle[] = traces.flatMap(({ side, sideName, which, name, color, points }) => {
      const dot = (id: string, label: string, index: number): Handle[] => {
        const at = points[index];
        return at ? [{ id: `${side}:${id}`, label: `${sideName}${label}`, color, at: place(at), vertex: skin.quads[toLevel(at, skin.level)[0] * 4]! }] : [];
      };
      return [
        // An end beyond the rim of an opening keeps its handle at the last point on the skin.
        ...dot(`${which}0`, `${name}端点`, points.findIndex((p) => p !== null)),
        ...dot(`${which}1`, `${name}端点`, points.length - 1 - points.slice().reverse().findIndex((p) => p !== null)),
        ...(which === 'h' ? dot('center', '中心', (points.length - 1) / 2) : []),
      ];
    });
    viewer.current?.setLines(traces.map(({ color, points }) => ({ color, points: points.map((p) => p && place(p)) })), handles);
  }, [traces, positions, skin]);

  const structureKey = productionKey(project);
  const [built, setBuilt] = useState<{ key: string; draft: boolean; result: StructureResult } | null>(null);
  const [buildError, setBuildError] = useState<{ key: string; message: string } | null>(null);
  const client = useRef<StructureClient | null>(null);
  useEffect(() => {
    const created = new StructureClient((reply) => {
      if (reply.type === 'structure') setBuilt(reply);
      else if (reply.type === 'error') setBuildError({ key: reply.key ?? '', message: reply.message });
    });
    client.current = created;
    return () => { client.current = null; created.dispose(); };
  }, []);
  const structureResult = built?.key === structureKey && !built.draft ? built.result : null;
  const wantStructure = canBuild && (tab === 'structure' || structure.confirmed);
  useEffect(() => {
    if (!wantStructure || structureResult) return undefined;
    const timer = setTimeout(() => {
      setBuildError(null);
      client.current?.request(rig, { key: structureKey, ...latest.current, heightMm, stretch, structure });
    }, 150);
    return () => clearTimeout(timer);
  }, [wantStructure, structureResult, structureKey, rig, heightMm, stretch, structure]);
  // While parameters change, the last result stays on screen until the next one arrives.
  const shown = tab === 'structure' ? built?.result ?? null : null;
  useEffect(() => viewer.current?.setCut(shown), [shown, skin, cap]);
  const [section, setSection] = useState(false);
  useEffect(() => viewer.current?.setHeadSection(section && shown !== null), [section, shown]);
  useEffect(() => viewer.current?.setPlane(tab === 'structure' && panel === 'cut' ? plane : null), [tab, panel, plane]);

  const latest = useRef({ values, regions });
  latest.current = { values, regions };
  useEffect(() => {
    let stop: (() => void) | null = null;
    const timer = setTimeout(() => {
      stop = startJob({ mode: 'head', rig, ...latest.current, heightMm, stretch }, (reply) => {
        if (reply.type === 'head') setCheck({ key, result: reply.result });
        else if (reply.type === 'error') setMessage(`检查失败：${reply.message}`);
      });
    }, 250);
    return () => { clearTimeout(timer); stop?.(); };
  }, [key, rig, heightMm, stretch]);

  /** The side adjusted last. Turning symmetry on copies it to the other side. */
  const lastSide = useRef<Side>('L');
  const setValue = (id: string, side: Side, mm: number): void => {
    lastSide.current = side;
    const value = Math.max(-1, Math.min(1, mm / RANGE_MM));
    edit(`${id}:${side}`, (p) => ({
      ...p,
      controls: { ...p.controls, ...(p.symmetry ? { [`${id}_L`]: value, [`${id}_R`]: value } : { [`${id}_${side}`]: value }) },
    }));
  };
  const mirrored = (lines: ControlLines): ControlLines => ({ ...lines, center: model.mirrorAnchor(lines.center) });
  const setLines = (id: string, side: Side, action: string, change: (lines: ControlLines) => ControlLines): void => {
    lastSide.current = side;
    edit(`${id}:${action}`, (p) => {
      const old = p.rig!.regions!;
      const lines = change(old[`${id}_${side}`]!);
      if (lines === old[`${id}_${side}`]) return p;
      const next = { ...old, [`${id}_${side}`]: lines };
      if (p.symmetry) next[`${id}_${side === 'L' ? 'R' : 'L'}`] = mirrored(lines);
      return { ...p, rig: { ...p.rig!, regions: next } };
    });
  };
  const drag = (handle: string, to: Anchor | null): void => {
    if (!to) { commit(); return; }
    const [side, part] = handle.split(':') as [Side, string];
    const at = toCage(to, precision);
    setLines(activeRegion!.id, side, part, (lines) => {
      if (part === 'center') return field.canCenter(at) ? { ...lines, center: at } : lines;
      const offset = field.offset(lines, side, at);
      return offset ? moveEnd(lines, part[0] as 'h' | 'v', +part[1]! as 0 | 1, offset) : lines;
    });
  };
  useEffect(() => { if (viewer.current) viewer.current.onDrag = drag; });
  const setSymmetry = (on: boolean): void => {
    edit('symmetry', (p) => {
      const controls = { ...p.controls };
      const next: RegionSet = { ...p.rig!.regions! };
      const from = lastSide.current;
      const other = from === 'L' ? 'R' : 'L';
      if (on) {
        for (const { id } of HEAD_CONTROLS) controls[`${id}_${other}`] = controls[`${id}_${from}`] ?? 0;
        for (const id of Object.keys(rig.regions)) next[`${id}_${other}`] = mirrored(next[`${id}_${from}`]!);
      }
      return { ...p, symmetry: on, controls, rig: { ...p.rig!, regions: next } };
    });
    commit();
  };
  const reset = (): void => {
    edit('reset', (p) => ({ ...p, controls: Object.fromEntries(Object.keys(p.controls).map((k) => [k, 0])), rig: { ...p.rig!, regions: initial.rig!.regions!, stretch: NO_STRETCH } }));
    commit();
  };
  const setStretch = (axis: keyof Stretch, value: number): void =>
    edit(`stretch-${axis}`, (p) => ({ ...p, rig: { ...p.rig!, stretch: { ...p.rig!.stretch!, [axis]: value } } }));
  const setHeight = (value: number): void => {
    edit('height', (p) => ({ ...p, rig: { ...p.rig!, heightMm: value } }));
    commit();
  };
  const setStructure = (change: Partial<Structure>): void =>
    edit(`structure-${Object.keys(change).join()}`, (p) => ({ ...p, rig: { ...p.rig!, structure: { ...p.rig!.structure!, ...change } } }));
  const importProject = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    try {
      const text = await file.text();
      if (file.name.endsWith('.rig.json')) {
        onOpenRig(parseRig(text));
        return;
      }
      const loaded = parseProject(text);
      if (loaded.rig?.id !== rig.id) throw new Error('这个工程不属于当前头模');
      // Files from before the distribution sliders shaped their weights differently.
      const old = Object.values(loaded.rig.regions ?? {}).some(({ h, v }) => h.half === undefined || v.half === undefined);
      const saved = old ? undefined : loaded.rig.regions;
      const problem = saved && regionsError(saved, model);
      const inside = loaded.rig.structure ?? DEFAULT_STRUCTURE;
      const broken = problem ?? structureError(inside);
      if (broken) throw new Error(broken);
      edit('import', () => ({ ...loaded, rig: { id: loaded.rig!.id, heightMm: loaded.rig!.heightMm, regions: saved ?? initial.rig!.regions!, stretch: loaded.rig!.stretch ?? NO_STRETCH, structure: inside } }));
      commit();
      setMessage(saved ? null : '这个工程来自旧版本。滑块数值已恢复，控制线用默认值，外形会有变化。');
    } catch (cause) {
      setMessage(`导入失败：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  };

  const fineParts = (): { name: string; positions: Float32Array | Float64Array; faces: Uint32Array }[] => {
    if (structure.confirmed && structureResult) return (['face', 'cap'] as const).map((part) => {
      const { positions: p, indices } = structureResult[part];
      return { name: `${rig.id}_${part}`, positions: p, faces: indices };
    });
    const face = model.mesh(EXPORT_LEVEL);
    const back = model.cap?.mesh(EXPORT_LEVEL);
    return [
      { name: `${rig.id}_face`, positions: deform(face, values, scale, field.weights(regions, EXPORT_LEVEL)), faces: face.triangles },
      ...(back ? [{ name: `${rig.id}_cap`, positions: scaled(back, scale), faces: back.triangles }] : []),
    ];
  };
  const exportStl = (index: number): void => {
    const { name, positions: p, faces } = fineParts()[index]!;
    download(`${name}.stl`, writeBinaryStl({ positions: p, indices: faces }, name), 'model/stl');
  };
  /** One file per part. Both stay in assembled position, so they line up when opened together. */
  const exportObj = (index: number): void => {
    const part = fineParts()[index]!;
    download(`${part.name}.obj`, writeObj([part], 3), 'text/plain');
  };
  const exportCage = (index: number): void => {
    const back = model.cap?.mesh(0);
    const part = index === 1 && back
      ? { name: `${rig.id}_cap_cage`, positions: scaled(back, scale), faces: back.quads }
      : { name: `${rig.id}_face_cage`, positions: deform(cage, values, scale, field.weights(regions, 0)), faces: cage.quads };
    download(`${part.name}.obj`, writeObj([part], 4), 'text/plain');
  };

  const sound = current !== null && current.crossings === 0 && current.folded === 0 && current.interfaceMm < FLAT_MM;
  /** With an accepted cut, only parts with a sound connection leave the page. */
  const exportable = !!current?.ok && (!structure.confirmed || (structureResult !== null && structureResult.linked && failed(structureResult).length === 0));
  const sides = project.symmetry ? ([['L', '']] as [Side, string][]) : SIDES;

  return (
    <div className="bench head-bench">
      <header>
        <strong>BJD Creator</strong>
        <span className="muted">{rig.nameZh}</span>
        <span className="grow" />
        <input ref={fileInput} type="file" accept=".json" hidden data-testid="import-head-project"
          onChange={(e) => { void importProject(e.target.files?.[0]); e.target.value = ''; }} />
        <button className="primary" onClick={() => download(`${rig.id}.project.json`, serializeProject(project), 'application/json')}>保存</button>
        <button onClick={() => fileInput.current?.click()}>导入</button>
        <button onClick={undo} disabled={!canUndo}>撤销</button>
        <button onClick={redo} disabled={!canRedo}>重做</button>
        <button onClick={reset}>重置</button>
      </header>

      <section className="stage">
        <div className="canvas" ref={host} />
        {current && !current.ok && <div className="clash" role="status">当前组合会穿模或翻面，请减小位移</div>}
        {current?.ok && tab === 'structure' && structureResult && failed(structureResult).length > 0 && <div className="clash" role="status">结构不合格：{failed(structureResult)[0]!.labelZh}</div>}
        {message && <div className="alert" role="alert">{message}<button onClick={() => setMessage(null)}>关闭</button></div>}
      </section>

      <aside>
        {canBuild && (
          <nav className="tabs" aria-label="步骤">
            <button aria-pressed={tab === 'sculpt'} onClick={() => setTab('sculpt')}>捏脸</button>
            <button aria-pressed={tab === 'structure'} onClick={() => setTab('structure')}>结构</button>
          </nav>
        )}
        {tab === 'structure' ? (
          <StructurePanel panel={panel} onPanel={setPanel} structure={structure} result={structureResult}
            error={buildError?.key === structureKey || buildError?.key === '' ? buildError.message : null} onChange={setStructure} onCommit={commit} />
        ) : (<>
        <nav className="categories" aria-label="编辑分类">
          {CATEGORIES.map((item) => (
            <button key={item.nameZh} aria-pressed={item === category}
              onClick={() => { setCategory(item); setRegion(item.regions.find((r) => isOpenRegion(r.id))); }}>
              {item.nameZh}{!item.regions.some((r) => isOpenRegion(r.id)) && item.nameZh !== WHOLE && <small>未开放</small>}
            </button>
          ))}
        </nav>

        <section className="selection">
          <h2>当前选择：{region?.nameZh ?? category.nameZh}</h2>
          {category.regions.length > 1 && (
            <div className="row">
              {category.regions.map((r) => (
                <button key={r.id} disabled={!isOpenRegion(r.id)} aria-pressed={r === region} onClick={() => setRegion(r)}>{r.nameZh}</button>
              ))}
            </div>
          )}
          {category.nameZh === WHOLE && (
            <>
              {STRETCH.map(([axis, name, hint]) => (
                <div className="control" key={axis}>
                  <label htmlFor={`stretch-${axis}`}>{name}（{hint}）</label>
                  <input id={`stretch-${axis}`} type="range" min={MIN_STRETCH} max={MAX_STRETCH} step={0.005} value={stretch[axis]}
                    title={`${Math.round(stretch[axis] * 1000) / 10}%`}
                    onChange={(e) => setStretch(axis, +e.target.value)} onPointerUp={commit} onKeyUp={commit} onBlur={commit}
                    onDoubleClick={() => { setStretch(axis, 1); commit(); }} />
                  <output data-testid={`size-${axis}`}>{(box[axis] * scale[{ width: 0, depth: 1, length: 2 }[axis]]!).toFixed(1)} mm</output>
                </div>
              ))}
              <p className="muted">{cap ? '面壳和后盖一起缩放' : '整个头一起缩放'}，范围 80%–120%。眼眶、颈口和壁厚也会随之改变，装眼珠和连接身体前请重新核对。双击滑块复位。</p>
            </>
          )}
          {!activeRegion && category.nameZh !== WHOLE && <p className="muted">这一类还不能调整。</p>}
          {activeRegion && HEAD_CONTROLS.filter((c) => c.region === activeRegion.id).map((control) => sides.map(([side, name]) => {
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
          {activeRegion && sides.map(([side, name]) => LINES.map(([which, , , title]) => {
            const id = `half_${which}_${side}`;
            const { half } = regions[`${activeRegion.id}_${side}`]![which];
            const setHalf = (value: number): void =>
              setLines(activeRegion.id, side, `half-${which}`, (lines) => ({ ...lines, [which]: { ...lines[which], half: value } }));
            const hint = `权重降到一半的位置，占${title}控制线的比例。越大越饱满，越小越集中`;
            return (
              <div className="control" key={id}>
                <label htmlFor={id} title={hint}>{title}分布{name}</label>
                <input id={id} type="range" min={MIN_HALF} max={MAX_HALF} step={0.01} value={half} title={hint}
                  onChange={(e) => setHalf(+e.target.value)} onPointerUp={commit} onKeyUp={commit} onBlur={commit}
                  onDoubleClick={() => { setHalf(rig.regions[activeRegion.id]![which].half); commit(); }} />
                <output data-testid={id}>{Math.round(half * 100)}%</output>
              </div>
            );
          }))}
          {activeRegion && (
            <>
              <p className="muted">位移单位 mm，向上、向外、向前为正。分布越大越饱满，越小越集中。双击滑块复位。{!project.symmetry && '左右以娃自身为准，正面看时左侧在画面右边。'}</p>
              <div className="row">
                <label><input type="checkbox" checked={showLines} onChange={(e) => setShowLines(e.target.checked)} /> 控制线和热力图</label>
                <label><input type="checkbox" checked={showOriginal} onChange={(e) => setShowOriginal(e.target.checked)} /> 显示原始</label>
              </div>
              {showLines && (
                <>
                  <div className="legend" style={{ background: `linear-gradient(90deg, ${HEAT.map((c) => `rgb(${c.map(toScreen).join()})`).join()})` }}><span>权重 0</span><span>1</span></div>
                  <p className="muted">拖动中心点改位置，拖动端点改长度和方向。</p>
                  <div className="row">
                    {sides.map(([side, name]) => LINES.map(([which, title]) => (
                      <label key={side + which}>
                        <input type="checkbox" checked={regions[`${activeRegion.id}_${side}`]![which].straight}
                          onChange={(e) => { setLines(activeRegion.id, side, 'straight', (lines) => setStraight(lines, which, e.target.checked)); commit(); }} /> {title}{name}保持直线
                      </label>
                    )))}
                  </div>
                </>
              )}
            </>
          )}
        </section>
        </>)}

        <details>
          <summary>尺寸、检查和导出</summary>
          <h2>实际尺寸</h2>
          <MmField id="height" label="面壳高度" value={heightMm} limits={[10, 400]} onApply={setHeight} />
          <p className="muted">原文件没有单位，默认 {rig.defaultHeightMm} mm 是假设值。请改成下巴到面壳最高点的实测高度。</p>

          <h2>穿模检查</h2>
          {current ? (
            <div data-testid="head-check">
              <p className={sound ? 'ok' : 'warn'}>{sound ? '眉骨区域未发现穿模或翻面' : `发现 ${current.crossings} 处穿插、${current.folded} 个翻面`}</p>
              <p className="muted">最薄处 {current.wallMm.toFixed(2)} mm，原始 {current.baseWallMm.toFixed(2)} mm（{current.samples} 点抽样，未计入眼珠）</p>
            </div>
          ) : <p className="muted">检查中…</p>}

          <h2>导出</h2>
          <div className="row">
            {(cap ? ['面壳', '后盖'] : ['面壳']).map((part, i) => (
              <Fragment key={part}>
                <button className="primary" disabled={!exportable} onClick={() => exportObj(i)}>{part} OBJ</button>
                <button disabled={!exportable} onClick={() => exportStl(i)}>{part} STL</button>
                <button onClick={() => exportCage(i)}>{part}控制网格</button>
              </Fragment>
            ))}
          </div>
          <p className="muted">{structure.confirmed ? 'OBJ 和 STL 带新的壁厚、切割和连接结构，检查不合格时不能导出。眼槽和 S勾卡槽未完成，还不能投产。' : 'OBJ 和 STL 目前是原模型的分件，不含新的壁厚和连接结构。要带上结构，请先在「结构 → 切割」里确认切割。'}{cap && '每件存一个文件，同时打开时位置对齐。'}控制网格始终是原模型的分件。</p>
          <p><a href="#models">其他模型和测试件</a></p>
        </details>
      </aside>

      <footer>
        {CAMERAS.map(([name, label]) => (
          <button key={name} onClick={() => viewer.current?.setCamera(name)}>{label}</button>
        ))}
        <label title="打开时，以刚调过的一侧为准"><input type="checkbox" checked={project.symmetry} onChange={(e) => setSymmetry(e.target.checked)} /> 对称</label>
        <label><input type="checkbox" checked={showCage} onChange={(e) => setShowCage(e.target.checked)} /> 线框</label>
        {cap && (
          <label>爆炸 <input type="range" min={0} max={60} step={1} value={explode} aria-label="爆炸距离"
            onChange={(e) => setExplode(+e.target.value)} /></label>
        )}
        {tab === 'structure' && <label><input type="checkbox" checked={section} onChange={(e) => setSection(e.target.checked)} /> 剖面</label>}
        <label>预览精度 <select value={precision} onChange={(e) => setPrecision(+e.target.value)}>
          {PRECISIONS.map(([level, name]) => <option key={level} value={level}>{name}</option>)}
        </select></label>
      </footer>
    </div>
  );
}

/** Size of the assembled head in cage units, measured on the exported shape. */
function unitBox(model: HeadModel): Stretch {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const part of [model, model.cap]) {
    part?.mesh(EXPORT_LEVEL).base.forEach((x, i) => {
      min[i % 3] = Math.min(min[i % 3]!, x);
      max[i % 3] = Math.max(max[i % 3]!, x);
    });
  }
  return { width: max[0]! - min[0]!, depth: max[1]! - min[1]!, length: max[2]! - min[2]! };
}

/** The cage's edges, followed along the skin so that they never sink into it. */
function cageLines(cage: HeadMesh, skin: HeadMesh): Uint32Array {
  let sides: [quad: number, side: number][] = [];
  cage.quads.forEach((a, i) => {
    // Neighbouring quads walk a shared edge in opposite directions.
    if (a < cage.quads[i % 4 === 3 ? i - 3 : i + 1]!) sides.push([i >> 2, i % 4]);
  });
  // Child k starts at corner k, so half of a side is its first side and half is the next child's last.
  for (let level = cage.level; level < skin.level; level++) {
    sides = sides.flatMap(([f, k]) => [[f * 4 + k, 0], [f * 4 + ((k + 1) % 4), 3]] as [number, number][]);
  }
  return Uint32Array.from(sides.flatMap(([f, k]) => [skin.quads[f * 4 + k]!, skin.quads[f * 4 + ((k + 1) % 4)]!]));
}

/** Heat map colours for weight 0, 0.5 and 1, as linear light. */
const HEAT = [[0.1, 0.35, 0.8], [0.9, 0.75, 0.05], [0.9, 0.05, 0.05]] as const;
const toScreen = (c: number): number => Math.round(255 * (1.055 * c ** (1 / 2.4) - 0.055));

/** Plain skin, or a heat map of the weights that move it. Skin without weight keeps its colour. */
function skinColors(mesh: HeadMesh, weights: Weights | null): Float32Array {
  const out = new Float32Array(mesh.count * 3);
  for (let v = 0; v < mesh.count; v++) out.set(SKIN, v * 3);
  if (!weights) return out;
  const groups = Object.values(weights.groups);
  for (const v of weights.moving) {
    const w = Math.min(1, groups.reduce((sum, g) => sum + g[v]!, 0));
    const i = Math.min(HEAT.length - 2, Math.floor(w * (HEAT.length - 1)));
    const t = w * (HEAT.length - 1) - i;
    // Low weights fade into the skin colour.
    const mix = Math.min(1, w * 8);
    for (let k = 0; k < 3; k++) {
      const hot = HEAT[i]![k]! * (1 - t) + HEAT[i + 1]![k]! * t;
      out[v * 3 + k] = SKIN[k]! * (1 - mix) + hot * mix;
    }
  }
  return out;
}
