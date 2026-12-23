import { describe, expect, it } from 'vitest';
import { failed, run, shell } from './shell-helper';

describe('T03 shell, key and wall faults', () => {
  it('blocks an oversized key and locates the overlap', () => {
    const result = run(shell({ keyWidth: 6.8 }));
    expect(failed(result)).toEqual(expect.arrayContaining(['collision.face-cap', 'clearance.key', 'motion.cap']));
    expect(result.report.checks.find((c) => c.id === 'collision.face-cap')!.at![2]).toBeGreaterThan(25);
    expect(result.stl).toBeNull();
    expect(result.overlaps.length).toBeGreaterThan(0);
  });

  it('blocks a key that still fits but has lost its clearance', () => {
    const ids = failed(run(shell({ keyWidth: 6.1 })));
    expect(ids).toContain('clearance.key');
    expect(ids).not.toContain('collision.face-cap');
  });

  it('blocks walls thinner than the requested minimum', () => {
    expect(failed(run(shell({ wallMin: 2.2 })))).toContain('thickness.cap');
  });

  it('blocks a shape change that thins the eyelid', () => {
    expect(failed(run(shell({}, { headWidth: -1 })))).toEqual(['thickness.face']);
  });
});
