import { describe, expect, it } from 'vitest';
import { failed, run, shell } from './shell-helper';
import { MissingFitError } from '../web/src/production/shell';

describe('T03 shell, part faults', () => {
  it('blocks an oversized eyeball at rest and on its way in', () => {
    const ids = failed(run(shell({ eyeDiameter: 15 })));
    expect(ids).toEqual(expect.arrayContaining(['collision.face-eyeL', 'collision.face-eyeR', 'motion.eye.left']));
  });

  it('blocks an oversized neck ball', () => {
    expect(failed(run(shell({ neckBallDiameter: 21 })))).toEqual(
      expect.arrayContaining(['collision.face-neck', 'clearance.neck', 'motion.head']),
    );
  });

  it('detects one blocked eye channel', () => {
    const ids = failed(run(shell(), { blockLeftEye: true }));
    expect(ids).toEqual(expect.arrayContaining(['mesh.face', 'channel.eye.left']));
    expect(ids).not.toContain('channel.eye.right');
  });

  it('refuses to treat a missing measurement as zero', () => {
    expect(() => run(shell({ neckBallDiameter: null }))).toThrow(MissingFitError);
  });
});
