import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { createProject, parseProject, productionKey, serializeProject, type Project } from '../core/project';
import { writeBinaryStl } from '../core/stl';
import type { HeadCheck } from '../head/check';
import { defaultRegions, RegionField, regionsError, type RegionSet } from '../head/field';
import { DEFAULT_MAGNETS, FLAT_MM, MAGNET_LIMITS, magnetSizes, MIN_WALL_MM, type Hole, type Magnets, type MagnetSettings } from '../head/magnets';
import { MAX_HALF, MIN_HALF, moveEnd, setStraight, type ControlLines } from '../head/lines';
import {
  CATEGORIES, deform, EXPORT_LEVEL, HEAD_CONTROLS, HeadModel, headScale, isOpenRegion, MAX_STRETCH, MIN_STRETCH, NO_STRETCH, parseRig,
  pointAt, RANGE_MM, scaled, toCage, toLevel, WHOLE, writeObj, type Anchor, type HeadMesh, type HeadRig, type HeadValues, type Scale, type Side, type Stretch, type Weights,
} from '../head/rig';
import { startJob } from '../production/client';
import { download } from './download';
import { useProjectHistory } from './history';
import { SKIN, Viewer, type CameraName, type Handle } from './viewer';

const CAMERAS: [CameraName, string][] = [['front', '正面'], ['side', '侧面'], ['three-quarter', '45°'], ['back', '后面']];
const SIDES: [Side, string][] = [['L', '左'], ['R', '右']];
/** Subdivision steps of the preview. */
const PRECISIONS: [number, string][] = [[1, '低'], [2, '标准'], [3, '高']];
const LINES = [['h', '横线', '#0b3d91', '横向'], ['v', '竖线', '#8a1c7c', '纵向']] as const;
const MAGNET_FIELDS: [Exclude<keyof Magnets, 'enabled'>, string][] =
  [['radius', '磁铁半径'], ['thickness', '磁铁厚度'], ['gap', '单边装配间隙'], ['floor', '孔底余量']];
const STRETCH: [keyof Stretch, string, string][] = [['length', '长度', '上下'], ['width', '宽度', '左右'], ['depth', '深度', '前后']];

function headProject(model: HeadModel): Project {
  const { id, defaultHeightMm: heightMm } = model.rig;
  return { ...createProject('LOCAL-HEAD'), rig: { id, heightMm, regions: defaultRegions(model), stretch: NO_STRETCH, magnets: DEFAULT_MAGNETS }, view: { camera: 'three-quarter', projection: 'ortho' } };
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
  const saved = project.rig!.magnets!;
  const magnets = useMemo(() => magnetSizes(saved, heightMm), [saved, heightMm]);
  const values = useMemo(() => valuesOf(project), [project]);

  const [precision, setPrecision] = useState(EXPORT_LEVEL);
  const cage = model.mesh(0);
  const skin = model.mesh(precision);
  const cap = model.cap?.mesh(precision) ?? null;
  const weights = useMemo(() => field.weights(regions, precision), [field, regions, precision]);
  const scale = useMemo(() => headScale(rig, heightMm, stretch), [rig, heightMm, stretch]);
  /** Way the cap comes off, stretched with the head so that it still does not catch. */
  const open = useMemo((): [number, number, number] => {
    const way = (rig.cap?.open ?? [0, 1, 0]).map((x, k) => x * scale[k]!);
    return way.map((x) => x / Math.hypot(...way)) as [number, number, number];
  }, [rig, scale]);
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

  const key = productionKey(project);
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

  const activeRegion = region && isOpenRegion(region.id) ? region : null;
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

  const cut = current?.magnets ?? null;
  useEffect(() => {
    viewer.current?.setCut(cut, cut && showLines && activeRegion ? cutColors(model, field.weights(regions, EXPORT_LEVEL), values, scale, cut.face.view.positions) : null);
  }, [cut, skin, cap, showLines, activeRegion, model, field, regions, values, scale]);

  const latest = useRef({ values, regions });
  latest.current = { values, regions };
  useEffect(() => {
    let stop: (() => void) | null = null;
    const timer = setTimeout(() => {
      stop = startJob({ mode: 'head', rig, ...latest.current, heightMm, stretch, magnets }, (reply) => {
        if (reply.type === 'head') setCheck({ key, result: reply.result });
        else if (reply.type === 'error') setMessage(`检查失败：${reply.message}`);
      });
    }, 250);
    return () => { clearTimeout(timer); stop?.(); };
  }, [key, rig, heightMm, stretch, magnets]);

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
  const setMagnets = (change: Partial<MagnetSettings>): void => {
    edit('magnets', (p) => ({ ...p, rig: { ...p.rig!, magnets: { ...p.rig!.magnets!, ...change } } }));
    commit();
  };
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
      if (problem) throw new Error(problem);
      edit('import', () => ({ ...loaded, rig: { ...loaded.rig!, regions: saved ?? initial.rig!.regions!, stretch: loaded.rig!.stretch ?? NO_STRETCH, magnets: loaded.rig!.magnets ?? DEFAULT_MAGNETS } }));
      commit();
      setMessage(saved ? null : '这个工程来自旧版本。滑块数值已恢复，控制线用默认值，外形会有变化。');
    } catch (cause) {
      setMessage(`导入失败：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  };

  const fineParts = (): { name: string; positions: Float32Array | Float64Array; faces: Uint32Array }[] => {
    if (cut) return [['face', cut.face], ['cap', cut.cap]].map(([name, mesh]) => {
      const { positions: p, indices } = mesh as typeof cut.face;
      return { name: `${rig.id}_${name as string}`, positions: p, faces: indices };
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
        {current && !current.ok && <div className="clash" role="status">{sound ? '磁铁孔会穿透模型，请减小磁铁尺寸' : '当前组合会穿模或翻面，请减小位移'}</div>}
        {message && <div className="alert" role="alert">{message}<button onClick={() => setMessage(null)}>关闭</button></div>}
      </section>

      <aside>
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

          {rig.interface && (
            <>
              <h2>磁铁孔</h2>
              <label><input type="checkbox" checked={magnets.enabled} onChange={(e) => setMagnets({ enabled: e.target.checked })} /> 启用磁铁孔</label>
              {magnets.enabled && (
                <>
                  {MAGNET_FIELDS.map(([name, label]) => (
                    <MmField key={name} id={`magnet-${name}`} label={label} value={magnets[name]} limits={MAGNET_LIMITS[name]}
                      onApply={(value) => setMagnets({ [name]: value })}
                      onClear={name === 'radius' || name === 'thickness' ? () => setMagnets({ [name]: undefined }) : undefined} />
                  ))}
                  <p className="muted">每侧孔径 {mm2(2 * (magnets.radius + magnets.gap))} mm，孔深 {mm2(magnets.thickness + magnets.floor)} mm。面壳和后盖各装一块，尺寸不随头部比例改变。半径和厚度默认按面壳高度等比给出，填了自己的数值就不再变，清空可恢复默认。</p>
                  {cut ? <MagnetReport holes={cut.holes} /> : <p className="muted">{current ? '请先解决穿模，再生成磁铁孔。' : '正在生成磁铁孔…'}</p>}
                </>
              )}
            </>
          )}

          <h2>导出</h2>
          <div className="row">
            {(cap ? ['面壳', '后盖'] : ['面壳']).map((part, i) => (
              <Fragment key={part}>
                <button className="primary" disabled={!current?.ok} onClick={() => exportObj(i)}>{part} OBJ</button>
                <button disabled={!current?.ok} onClick={() => exportStl(i)}>{part} STL</button>
                <button onClick={() => exportCage(i)}>{part}控制网格</button>
              </Fragment>
            ))}
          </div>
          <p className="muted">面壳和后盖各存一个文件，同时打开时位置对齐。OBJ 和 STL 由控制网格细分得到，固定用“标准”精度。细分会把接缝以外的硬边变圆。面壳和后盖的配合面完全贴合，没有留打印间隙，暂时不能用于试装。{rig.interface && (magnets.enabled ? 'OBJ 和 STL 带磁铁孔，控制网格不带。' : '当前导出不带磁铁孔。')}</p>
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
        <label>预览精度 <select value={precision} onChange={(e) => setPrecision(+e.target.value)}>
          {PRECISIONS.map(([level, name]) => <option key={level} value={level}>{name}</option>)}
        </select></label>
      </footer>
    </div>
  );
}

const mm2 = (x: number): string => String(+x.toFixed(2));

/** A number in millimetres that applies on Enter or when the field loses focus. */
function MmField({ id, label, value, limits: [min, max], onApply, onClear }: {
  id: string; label: string; value: number; limits: readonly [number, number]; onApply: (value: number) => void;
  /** Called when the field is emptied, if that means something. */
  onClear?: () => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const apply = (): void => {
    const next = Number(text.replace(',', '.'));
    if (text.trim() === '') {
      setText(String(value));
      onClear?.();
    } else if (!(next >= min && next <= max)) setText(String(value));
    else if (next !== value) onApply(next);
  };
  return (
    <div className="control">
      <label htmlFor={id}>{label}</label>
      <input id={id} inputMode="decimal" value={text} title={`${min}–${max} mm`} onChange={(e) => setText(e.target.value)}
        onBlur={apply} onKeyDown={(e) => { if (e.key === 'Enter') apply(); }} />
      <span>mm</span>
    </div>
  );
}

function MagnetReport({ holes }: { holes: Hole[] }) {
  const name = ({ part, magnet }: Hole): string => `${part === 'face' ? '面壳' : '后盖'}${['后侧', '前侧'][magnet] ?? magnet + 1}`;
  const through = holes.filter((h) => h.wallMm === 0);
  const thin = holes.filter((h) => h.wallMm > 0 && h.wallMm < MIN_WALL_MM);
  const least = Math.min(...holes.map((h) => h.wallMm));
  return (
    <div data-testid="magnet-check">
      {through.length > 0 && <p className="warn">空间不足：{through.map(name).join('、')}的磁铁孔会穿透模型。请减小半径或厚度，导出已停用。</p>}
      {thin.length > 0 && <p className="warn">壁厚不足：{thin.map((h) => `${name(h)} ${h.wallMm.toFixed(2)} mm`).join('、')}，低于 {MIN_WALL_MM} mm。</p>}
      {least >= MIN_WALL_MM && <p className="ok">孔周围最薄 {least.toFixed(2)} mm</p>}
    </div>
  );
}

/** Heat map for the cut face. Cutting keeps every other vertex exactly where it was. */
function cutColors(model: HeadModel, weights: Weights, values: HeadValues, scale: Scale, cut: Float32Array): Float32Array {
  const mesh = model.mesh(EXPORT_LEVEL);
  const p = new Float32Array(deform(mesh, values, scale, weights));
  const colors = skinColors(mesh, weights);
  const key = (a: Float32Array, i: number): string => `${a[i]},${a[i + 1]},${a[i + 2]}`;
  const at = new Map<string, number>();
  for (const v of weights.moving) at.set(key(p, v * 3), v * 3);
  const out = cut.map((_, i) => SKIN[i % 3]!);
  for (let i = 0; i < cut.length; i += 3) {
    const from = at.get(key(cut, i));
    if (from !== undefined) out.set(colors.subarray(from, from + 3), i);
  }
  return out;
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
