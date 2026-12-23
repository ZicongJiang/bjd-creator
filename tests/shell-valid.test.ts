import { describe, expect, it } from 'vitest';
import { failed, run, shell } from './shell-helper';
import { boundsOf, readBinaryStl } from '../web/src/core/stl';

describe('T03 shell, valid inputs', () => {
  it('passes every check at default values and exports two readable parts', () => {
    const result = run(shell());
    expect(failed(result)).toEqual([]);
    expect(result.report.status).toBe('digital-pass');
    const face = boundsOf(readBinaryStl(result.stl!.face).positions);
    const cap = boundsOf(readBinaryStl(result.stl!.cap).positions);
    expect(face.max[0] - face.min[0]).toBeCloseTo(64, 1);
    expect(cap.max[1] - face.min[1]).toBeCloseTo(92, 1);
  });

  it.each([[{ headWidth: 1 }], [{ eyeSpacing: 1 }], [{ eyeSpacing: -1 }]])('stays valid at %o', (controls) => {
    expect(failed(run(shell({}, controls)))).toEqual([]);
  });
});
