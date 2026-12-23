import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { serializeProject } from '../web/src/core/project';
import { readBinaryStl } from '../web/src/core/stl';
import { run as runShell, shell } from './shell-helper';
import { cube, vertexDistance, webStl } from './morph-helper';

/**
 * Set one of these to run the suite:
 *   BLENDER=/path/to/blender          the desktop application
 *   BLENDER_PYTHON=/path/to/python    a Python that has the bpy package
 */
const { BLENDER, BLENDER_PYTHON } = process.env;

function replay(projectText: string): { code: number | null; report: Record<string, unknown>; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'bjd-replay-'));
  const file = join(dir, 'project.json');
  writeFileSync(file, projectText);
  const tail = ['--', '--project', file, '--out', dir];
  const result = BLENDER
    ? spawnSync(BLENDER, ['-b', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1',
      '--python', 'blender/replay.py', ...tail])
    : spawnSync(BLENDER_PYTHON!, ['blender/replay.py', ...tail]);
  return { code: result.status, report: JSON.parse(readFileSync(join(dir, 'replay-report.json'), 'utf8')), dir };
}

describe.skipIf(!BLENDER && !BLENDER_PYTHON)('Blender replays the same project', () => {
  it.each([
    {}, { width: 0.5 }, { width: 1 }, { width: -1, frontDepth: 1 }, { width: 0.37, frontDepth: -0.62 },
  ] as Record<string, number>[])('matches the web STL at %o', async (controls) => {
    const project = cube(controls);
    const { code, dir } = replay(serializeProject(project));
    expect(code).toBe(0);
    const blender = readBinaryStl(readFileSync(join(dir, 'T02-CUBE.blender.stl')));
    const web = readBinaryStl(await webStl(project));
    expect(vertexDistance(web.positions, blender.positions)).toBeLessThan(0.01);
  });

  it('rejects a wrong version and a foreign control with distinct codes', () => {
    const wrongVersion = replay(serializeProject({ ...cube({}), assetVersion: '9.9.9' }));
    expect([wrongVersion.code, wrongVersion.report.kind]).toEqual([3, 'template']);
    const foreign = replay(serializeProject(cube({ mouthWidth: 0.2 })));
    expect([foreign.code, foreign.report.kind]).toEqual([2, 'project']);
  });
});

describe.skipIf(!BLENDER_PYTHON)('Blender inspects the exported shell', () => {
  it('finds two closed parts that do not cross', () => {
    const { stl, report } = runShell(shell());
    expect(report.status).toBe('digital-pass');
    const dir = mkdtempSync(join(tmpdir(), 'bjd-shell-'));
    writeFileSync(join(dir, 'face.stl'), stl!.face);
    writeFileSync(join(dir, 'cap.stl'), stl!.cap);
    const out = spawnSync(BLENDER_PYTHON!, ['blender/inspect_stl.py', '--', join(dir, 'face.stl'), join(dir, 'cap.stl')], { encoding: 'utf8' });
    const line = out.stdout.split('\n').find((l) => l.startsWith('RESULT '));
    const seen = JSON.parse(line!.slice(7)) as { parts: { nonManifoldEdges: number; volume: number; min: number[]; max: number[] }[]; crossingPairs: number };
    expect(seen.crossingPairs).toBe(0);
    for (const part of seen.parts) {
      expect(part.nonManifoldEdges).toBe(0);
      expect(part.volume).toBeGreaterThan(0);
    }
    expect(seen.parts[0]!.max[0]! - seen.parts[0]!.min[0]!).toBeCloseTo(64, 2);
  });
});
