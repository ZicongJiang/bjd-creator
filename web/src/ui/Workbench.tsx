import { strToU8, zipSync } from 'fflate';
import { useCallback, useEffect, useRef, useState } from 'react';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { assetUrl } from '../core/asset-url';
import { applyWeights, bakeToProduction, readMorphAsset, type MorphAsset } from '../core/morph';
import { ASSETS, morphWeights, productionKey, serializeProject, type Project } from '../core/project';
import { boundsOf, writeBinaryStl } from '../core/stl';
import { startJob } from '../production/client';
import type { CheckResult } from '../production/checks';
import type { PartMeshes, ProductionResult } from '../production/run';
import { download } from './download';
import { useProjectHistory } from './history';
import { Viewer, type CameraName } from './viewer';

interface Props {
  initial: Project;
  onNew: () => void;
  onImport: () => void;
}

const CAMERAS: [CameraName, string][] = [['front', '正面'], ['side', '侧面'], ['back', '背面'], ['three-quarter', '45°']];
const PARTS: [keyof PartMeshes, string][] = [
  ['face', '面壳'], ['cap', '后盖'], ['eyeL', '左眼珠'], ['eyeR', '右眼珠'], ['neck', '颈部参照'],
];
const FIT_FIELDS = [
  ['eyeDiameter', '眼珠直径', 0.1], ['neckBallDiameter', '颈球直径', 0.1], ['keyWidth', '定位键宽度', 0.1],
  ['gapPerSide', '单边间隙', 0.01], ['wallMin', '最小壁厚', 0.1],
] as const;
const GROUPS: [CheckResult['group'], string][] = [
  ['collision', '静态碰撞'], ['clearance', '配合间隙'], ['motion', '装配与活动'], ['mesh', '实体与孔道'],
  ['size', '尺寸'], ['thickness', '壁厚'], ['readback', 'STL 回读'],
];

const PREVIEW_ERROR = '无法生成当前形状';

type Job = { state: 'idle' } | { state: 'running'; labelZh: string; fraction: number } | { state: 'message'; text: string };

export function Workbench({ initial, onNew, onImport }: Props) {
  const history = useProjectHistory(initial);
  const { project, edit, commit } = history;
  const asset = ASSETS[project.assetId];
  const solid = asset.engine === 'solid';

  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const [morph, setMorph] = useState<MorphAsset | null>(null);
  const [saved, setSaved] = useState(() => serializeProject(initial));
  const [job, setJob] = useState<Job>({ state: 'idle' });
  const [result, setResult] = useState<ProductionResult | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [previewOverlaps, setPreviewOverlaps] = useState(0);
  const [explode, setExplode] = useState(0);
  const [section, setSection] = useState<number | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const cancelJob = useRef<(() => void) | null>(null);

  const key = productionKey(project);
  const current = result?.report.productionKey === key ? result : null;

  useEffect(() => {
    const created = new Viewer(host.current!);
    created.setCamera(initial.view.camera);
    viewer.current = created;
    return () => { viewer.current = null; created.dispose(); };
  }, [initial]);

  useEffect(() => {
    if (!asset.glb) return;
    let alive = true;
    new GLTFLoader().loadAsync(assetUrl(asset.glb)).then((gltf) => {
      if (!alive) return;
      const found = readMorphAsset(gltf.scene, Object.keys(morphWeights(initial)));
      viewer.current?.setModel(found.mesh);
      setMorph(found);
    }).catch((error: unknown) => {
      if (alive) setJob({ state: 'message', text: `模型加载失败：${String(error)}` });
    });
    return () => { alive = false; };
  }, [asset, initial]);

  useEffect(() => {
    if (!morph) return;
    applyWeights(morph.mesh, morphWeights(project));
    viewer.current?.render();
  }, [morph, project]);

  // Any geometry edit ends the running check and rebuilds the visible parts.
  const latest = useRef(project);
  latest.current = project;
  useEffect(() => {
    if (!solid) return;
    if (cancelJob.current) {
      cancelJob.current();
      cancelJob.current = null;
      setJob({ state: 'message', text: '参数已修改，之前的检查已停止。' });
    }
    let stop: (() => void) | null = null;
    const timer = setTimeout(() => {
      stop = startJob({ mode: 'preview', project: latest.current }, (reply) => {
        if (reply.type === 'preview') {
          viewer.current?.setParts(reply.result.parts, reply.result.overlaps);
          setPreviewOverlaps(reply.result.overlaps.length);
          setPreviewKey(key);
          setJob((j) => (j.state === 'message' && j.text.startsWith(PREVIEW_ERROR) ? { state: 'idle' } : j));
        } else if (reply.type === 'error') {
          setJob({ state: 'message', text: `${PREVIEW_ERROR}：${reply.message}` });
        }
      });
    }, 150);
    return () => { clearTimeout(timer); stop?.(); };
  }, [key, solid]);
  useEffect(() => () => cancelJob.current?.(), []);

  useEffect(() => viewer.current?.setExplode(explode), [explode]);
  useEffect(() => viewer.current?.setSection(section), [section]);

  const runChecks = (): void => {
    setJob({ state: 'running', labelZh: '启动', fraction: 0 });
    cancelJob.current = startJob({ mode: 'production', project }, (reply) => {
      if (reply.type === 'progress') {
        setJob({ state: 'running', labelZh: reply.labelZh, fraction: reply.fraction });
        return;
      }
      cancelJob.current = null;
      if (reply.type === 'production') {
        setResult(reply.result);
        viewer.current?.setParts(reply.result.parts, reply.result.overlaps);
        setJob({ state: 'idle' });
      } else if (reply.type === 'error') {
        setJob({ state: 'message', text: `检查失败：${reply.message}` });
      }
    });
  };
  const cancel = (): void => {
    cancelJob.current?.();
    cancelJob.current = null;
    setJob({ state: 'message', text: '已取消，设计没有改变。' });
  };

  const save = (): void => {
    const text = serializeProject(project);
    download(`${project.assetId}.project.json`, text, 'application/json');
    setSaved(text);
  };
  const exportCube = (): void => {
    if (morph) download(`${project.assetId}.stl`, writeBinaryStl(bakeToProduction(morph), project.assetId), 'model/stl');
  };
  const exportShell = (): void => {
    if (!current) return;
    const files: Record<string, Uint8Array> = {
      'project.json': strToU8(serializeProject(project)),
      'report.json': strToU8(`${JSON.stringify(current.report, null, 2)}\n`),
      'README.txt': strToU8('Unit: millimetres. Axes: Z up, face -Y. Both parts share one coordinate system.\nSynthetic test part, not a doll head.\n'),
    };
    if (current.stl) {
      files['face.stl'] = current.stl.face;
      files['cap.stl'] = current.stl.cap;
    }
    const kind = current.stl ? 'print-test' : 'diagnostics';
    download(`${project.assetId}.${kind}.zip`, zipSync(files) as Uint8Array<ArrayBuffer>, 'application/zip');
  };

  const locate = useCallback((check: CheckResult) => {
    if (!check.at) return;
    setExplode(0);
    setSection(check.at[0] + 0.01);
    viewer.current?.setCamera('side');
    viewer.current?.mark(check.at);
  }, []);

  const setControl = (name: string, value: number): void =>
    edit(`control:${name}`, (p) => ({ ...p, controls: { ...p.controls, [name]: value } }));
  const bounds = morph && !solid ? cubeSize(morph, project) : null;
  const dirty = serializeProject(project) !== saved;

  return (
    <div className="bench">
      <header>
        <strong>{asset.nameZh}</strong>
        <span className="tag">几何测试件，非头模</span>
        <span className="muted" data-testid="dirty">{dirty ? '有未保存的修改' : '无修改'}</span>
        <span className="grow" />
        <button onClick={onNew}>返回</button>
        <button onClick={onImport}>导入</button>
        <button onClick={history.undo} disabled={!history.canUndo}>撤销</button>
        <button onClick={history.redo} disabled={!history.canRedo}>重做</button>
        <button className="primary" onClick={save}>保存工程</button>
      </header>

      <section className="stage">
        <div className="canvas" ref={host} data-testid="canvas" />
        {solid && previewOverlaps > 0 && previewKey === key && (
          <div className="clash" role="status">发现 {previewOverlaps} 处穿模，已用红色标出</div>
        )}
        <footer>
          {CAMERAS.map(([name, label]) => (
            <button key={name} onClick={() => {
              edit('camera', (p) => ({ ...p, view: { ...p.view, camera: name } }));
              commit();
              viewer.current?.setCamera(name);
            }}>{label}</button>
          ))}
          {solid && (
            <>
              <label>爆炸 <input type="range" min={0} max={60} value={explode} aria-label="爆炸距离"
                onChange={(e) => setExplode(+e.target.value)} /></label>
              <label><input type="checkbox" checked={section !== null}
                onChange={(e) => setSection(e.target.checked ? 0 : null)} /> 剖切</label>
              {section !== null && (
                <input type="range" min={-36} max={36} step={0.5} value={section} aria-label="剖切位置"
                  onChange={(e) => setSection(+e.target.value)} />
              )}
              {PARTS.map(([name, label]) => (
                <label key={name}><input type="checkbox" checked={!hidden.has(name)} onChange={(e) => {
                  const next = new Set(hidden);
                  if (e.target.checked) next.delete(name); else next.add(name);
                  setHidden(next);
                  viewer.current?.setVisible(name, e.target.checked);
                }} /> {label}</label>
              ))}
            </>
          )}
        </footer>
      </section>

      <aside>
        <h2>形状</h2>
        {Object.entries(asset.controls).map(([name, spec]) => (
          <div className="control" key={name}>
            <label htmlFor={name}>{spec.labelZh}</label>
            <input id={name} type="range" min={spec.min} max={spec.max} step={0.01} value={project.controls[name]}
              onChange={(e) => setControl(name, +e.target.value)} onPointerUp={commit} onKeyUp={commit} onBlur={commit}
              onDoubleClick={() => { setControl(name, 0); commit(); }} />
            <output data-testid={`value-${name}`}>{(project.controls[name] ?? 0).toFixed(2)}</output>
          </div>
        ))}

        {bounds && (
          <>
            <p data-testid="size">尺寸 {bounds.map((v) => v.toFixed(2)).join(' × ')} mm</p>
            <button className="primary" onClick={exportCube}>导出 STL</button>
          </>
        )}

        {solid && (
          <>
            <h2>实测尺寸（mm）</h2>
            <p className="muted">壳体按眼珠 14、颈球 20、定位键 6 设计。这里填实物尺寸，过大就会被拦截。均为测试值。</p>
            {FIT_FIELDS.map(([name, label, step]) => (
              <div className="control" key={name}>
                <label htmlFor={name}>{label}</label>
                <input id={name} type="number" step={step} min={step} value={project.fit[name] ?? ''}
                  onChange={(e) => {
                    const value = e.target.value === '' ? null : +e.target.value;
                    if (value !== null && !(value > 0)) return;
                    edit(`fit:${name}`, (p) => ({ ...p, fit: { ...p.fit, [name]: value } }));
                  }} onBlur={commit} />
              </div>
            ))}

            <h2>生产检查</h2>
            {job.state === 'running' ? (
              <div data-testid="progress">
                <progress value={job.fraction} max={1} />
                <p>{job.labelZh}</p>
                <button onClick={cancel}>取消</button>
              </div>
            ) : (
              <button className="primary" onClick={runChecks}>开始检查</button>
            )}
            {result && !current && <p className="warn" data-testid="stale">参数已改变，旧报告已失效，请重新检查。</p>}
            {current && (
              <div data-testid="report">
                <p className={current.report.status === 'blocked' ? 'warn' : 'ok'} data-testid="status">
                  {current.report.statusZh}（{(current.report.durationMs / 1000).toFixed(1)} 秒）
                </p>
                <button onClick={exportShell}>{current.stl ? '下载两件 STL 和报告' : '下载诊断报告（不含 STL）'}</button>
                {GROUPS.map(([group, title]) => <Group key={group} title={title} onLocate={locate}
                  checks={current.report.checks.filter((c) => c.group === group)} />)}
              </div>
            )}
          </>
        )}
        {job.state === 'message' && <p className="muted" role="status" data-testid="message">{job.text}</p>}
      </aside>
    </div>
  );
}

function Group({ title, checks, onLocate }: {
  title: string; checks: CheckResult[]; onLocate: (check: CheckResult) => void;
}) {
  const failures = checks.filter((c) => c.status === 'fail').length;
  return (
    <details open={failures > 0}>
      <summary>{title}<span className={failures ? 'warn' : 'ok'}>{failures ? `${failures} 项未通过` : '通过'}</span></summary>
      <ul>
        {checks.map((check) => (
          <li key={check.id} className={check.status} data-check={check.id}>
            <b>{check.labelZh}</b>
            <span>{check.measured}</span>
            <span className="muted">要求：{check.required}</span>
            {check.at && <button onClick={() => onLocate(check)}>定位</button>}
          </li>
        ))}
      </ul>
    </details>
  );
}

function cubeSize(morph: MorphAsset, project: Project): number[] {
  applyWeights(morph.mesh, morphWeights(project));
  const { min, max } = boundsOf(bakeToProduction(morph).positions);
  return [0, 1, 2].map((k) => max[k]! - min[k]!);
}
