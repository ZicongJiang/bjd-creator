import { useEffect, useRef, useState } from 'react';
import { assetUrl, PUBLISHED_HEADS } from '../core/asset-url';
import { ASSETS, createProject, parseProject, type AssetId, type Project } from '../core/project';
import { parseRig, type HeadRig } from '../head/rig';
import { HeadBench } from './HeadBench';
import { Workbench } from './Workbench';

/** The private offline page carries its head model in this element. */
function embeddedRig(): HeadRig | null {
  const text = document.getElementById('embedded-rig')?.textContent;
  return text ? parseRig(text) : null;
}

/** The list of other models lives at #models, so the plain address opens the default head. */
function useModelsPage(): boolean {
  const read = (): boolean => location.hash === '#models';
  const [shown, setShown] = useState(read);
  useEffect(() => {
    const update = (): void => setShown(read());
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  return shown;
}

export function App() {
  const [opened, setOpened] = useState<{ project: Project; key: number } | null>(null);
  const [head, setHead] = useState<{ rig: HeadRig; key: number } | null>(() => {
    const rig = embeddedRig();
    return rig && { rig, key: 0 };
  });
  const showModels = useModelsPage();
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const rigInput = useRef<HTMLInputElement>(null);

  const open = (project: Project): void => {
    setError(null);
    setOpened((old) => ({ project, key: (old?.key ?? 0) + 1 }));
  };
  const importFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    try {
      const project = parseProject(await file.text());
      if (project.assetId === 'LOCAL-HEAD') throw new Error('请先打开对应的头模包，再在里面导入工程');
      open(project);
    } catch (cause) {
      // The current project stays as it is when an import fails.
      setError(`导入失败：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  };

  const showRig = (rig: HeadRig): void => {
    setHead((old) => ({ rig, key: (old?.key ?? 0) + 1 }));
    setError(null);
    location.hash = '';
  };
  const openRig = async (read: () => Promise<string>): Promise<void> => {
    try {
      showRig(parseRig(await read()));
    } catch (cause) {
      setError(`打开失败：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  };

  const openPublished = (path: string): Promise<void> => openRig(async () => {
    const response = await fetch(assetUrl(path));
    if (!response.ok) throw new Error(`下载头模失败（${response.status}）`);
    return response.text();
  });

  const defaultHead = PUBLISHED_HEADS[0];
  const loadDefault = !head && !showModels && defaultHead;
  useEffect(() => {
    if (loadDefault) void openPublished(loadDefault.path);
  }, [loadDefault]);

  const importer = (
    <input
      ref={fileInput} type="file" accept=".json,application/json" hidden data-testid="import"
      onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ''; }}
    />
  );
  const alert = error && (
    <div className="alert" role="alert">{error}<button onClick={() => setError(null)}>关闭</button></div>
  );

  // The head stays mounted behind the model list, so going there and back keeps the edits.
  const bench = head && (
    <div hidden={showModels}><HeadBench key={head.key} rig={head.rig} onOpenRig={showRig} /></div>
  );
  if (bench && !showModels) return bench;
  if (loadDefault) {
    return (
      <main className="start">
        {alert}
        {error
          ? <p><button onClick={() => void openPublished(loadDefault.path)}>重试</button> <a href="#models">其他模型和测试件</a></p>
          : <p>正在载入{loadDefault.nameZh}头模…</p>}
      </main>
    );
  }
  if (opened) {
    return (
      <>
        {bench}{alert}{importer}
        <Workbench
          key={opened.key} initial={opened.project}
          onNew={() => setOpened(null)} onImport={() => fileInput.current?.click()}
        />
      </>
    );
  }
  const entries = Object.entries(ASSETS) as [AssetId, (typeof ASSETS)[AssetId]][];
  return (
    <>
    {bench}
    <main className="start">
      {alert}{importer}
      <h1>BJD Creator</h1>
      {head && <p><a href="#">返回{head.rig.nameZh}头模</a></p>}
      <p>在浏览器里编辑、检查和导出。文件只在本机处理，不会上传。</p>
      <h2>头模</h2>
      <input
        ref={rigInput} type="file" accept=".json" hidden data-testid="open-rig"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void openRig(() => file.text());
          e.target.value = '';
        }}
      />
      <div className="cards">
        {PUBLISHED_HEADS.map((head) => (
          <button key={head.path} className="card" onClick={() => void openPublished(head.path)}>
            {head.nameZh}<small>{head.noteZh}</small>
          </button>
        ))}
        <button className="card" onClick={() => rigInput.current?.click()}>
          打开本地头模包<small>选择 .rig.json 文件，只在本机读取</small>
        </button>
        {entries.filter(([, a]) => a.kind === 'head').map(([id, asset]) => (
          <button key={id} className="card" disabled>
            {asset.nameZh}<small>{asset.reasonZh}</small>
          </button>
        ))}
      </div>
      <h2>几何测试件</h2>
      <p className="muted">用来验证形变、分件和碰撞检查，不是头模。</p>
      <div className="cards">
        {entries.filter(([, a]) => a.kind === 'fixture').map(([id, asset]) => (
          <button key={id} className="card" data-testid={`open-${id}`} onClick={() => open(createProject(id))}>
            {asset.nameZh}
          </button>
        ))}
      </div>
      <button onClick={() => fileInput.current?.click()}>导入已有工程</button>
    </main>
    </>
  );
}
