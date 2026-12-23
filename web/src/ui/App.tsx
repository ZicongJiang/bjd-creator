import { useRef, useState } from 'react';
import { ASSETS, createProject, parseProject, type AssetId, type Project } from '../core/project';
import { Workbench } from './Workbench';

export function App() {
  const [opened, setOpened] = useState<{ project: Project; key: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const open = (project: Project): void => {
    setError(null);
    setOpened((old) => ({ project, key: (old?.key ?? 0) + 1 }));
  };
  const importFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    try {
      open(parseProject(await file.text()));
    } catch (cause) {
      // The current project stays as it is when an import fails.
      setError(`导入失败：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  };

  const importer = (
    <input
      ref={fileInput} type="file" accept=".json,application/json" hidden data-testid="import"
      onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ''; }}
    />
  );
  const alert = error && (
    <div className="alert" role="alert">{error}<button onClick={() => setError(null)}>关闭</button></div>
  );

  if (opened) {
    return (
      <>
        {alert}{importer}
        <Workbench
          key={opened.key} initial={opened.project}
          onNew={() => setOpened(null)} onImport={() => fileInput.current?.click()}
        />
      </>
    );
  }
  const entries = Object.entries(ASSETS) as [AssetId, (typeof ASSETS)[AssetId]][];
  return (
    <main className="start">
      {alert}{importer}
      <h1>BJD Creator</h1>
      <p>在浏览器里编辑、检查和导出。文件只在本机处理，不会上传。</p>
      <h2>几何测试件</h2>
      <p className="muted">用来验证形变、分件和碰撞检查，不是头模。</p>
      <div className="cards">
        {entries.filter(([, a]) => a.kind === 'fixture').map(([id, asset]) => (
          <button key={id} className="card" data-testid={`open-${id}`} onClick={() => open(createProject(id))}>
            {asset.nameZh}
          </button>
        ))}
      </div>
      <h2>头模</h2>
      <div className="cards">
        {entries.filter(([, a]) => a.kind === 'head').map(([id, asset]) => (
          <button key={id} className="card" disabled>
            {asset.nameZh}<small>{asset.reasonZh}</small>
          </button>
        ))}
      </div>
      <button onClick={() => fileInput.current?.click()}>导入已有工程</button>
    </main>
  );
}
