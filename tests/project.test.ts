import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createProject, morphWeights, parseProject, productionKey, serializeProject, ProjectError,
} from '../web/src/core/project';

const text = (patch: object): string => JSON.stringify({ ...createProject('T03-SHELL'), ...patch });

describe('project file', () => {
  it('round-trips without loss', () => {
    const project = createProject('T03-SHELL');
    project.controls.headWidth = 0.35;
    project.view.camera = 'side';
    expect(parseProject(serializeProject(project))).toEqual(project);
  });

  it.each([
    ['broken JSON', '{'],
    ['unknown schema version', text({ schemaVersion: 2 })],
    ['other asset version', text({ assetVersion: '0.0.1' })],
    ['asset that is not open yet', text({ assetId: 'R01', assetVersion: 'draft.0', mouthMode: 'sculpted' })],
    ['control of another asset', text({ controls: { width: 0.2 } })],
    ['inherited property name as control', '{"controls":{"constructor":0},' + text({ controls: undefined }).slice(1)],
    ['control out of range', text({ controls: { headWidth: 1.5 } })],
    ['non-numeric control', text({ controls: { headWidth: '1+1' } })],
    ['zero measurement', text({ fit: { ...createProject('T03-SHELL').fit, eyeDiameter: 0 } })],
    ['extra field', text({ outputPath: '/tmp/x' })],
  ])('rejects %s', (_name, value) => {
    expect(() => parseProject(value)).toThrow(ProjectError);
  });

  it('accepts every sample in tests/fixtures', () => {
    const files = readdirSync('tests/fixtures');
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(() => parseProject(readFileSync(`tests/fixtures/${file}`, 'utf8'))).not.toThrow();
  });

  it('fills controls that an older file left out', () => {
    expect(parseProject(text({ controls: { headWidth: 0.1 } })).controls).toEqual({ headWidth: 0.1, eyeSpacing: 0 });
  });

  it('changes the production key for geometry but not for the camera', () => {
    const a = createProject('T03-SHELL');
    const camera = { ...a, view: { ...a.view, camera: 'back' as const } };
    const fit = { ...a, fit: { ...a.fit, gapPerSide: 0.2 } };
    expect(productionKey(camera)).toBe(productionKey(a));
    expect(productionKey(fit)).not.toBe(productionKey(a));
  });

  it('drives only one shape key per sign', () => {
    const project = createProject('T02-CUBE');
    project.controls.width = -0.4;
    expect(morphWeights(project)).toMatchObject({ width_pos: 0, width_neg: 0.4 });
  });
});
