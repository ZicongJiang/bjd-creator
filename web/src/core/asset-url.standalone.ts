import cube from '../../public/assets/T02-CUBE.glb?inline';
import qinglan from '../../public/assets/heads/qinglan.rig.json?url';

const INLINE: Record<string, string> = { 'assets/T02-CUBE.glb': cube, 'assets/heads/qinglan.rig.json': qinglan };

/** Same list as the site. The page opens the first one unless HEAD_RIG embeds another. */
export const PUBLISHED_HEADS = [{ nameZh: '青岚', noteZh: '眉骨可调', path: 'assets/heads/qinglan.rig.json' }];

export function assetUrl(path: string): string {
  const url = INLINE[path];
  if (!url) throw new Error(`asset ${path} is not in the standalone page`);
  return url;
}
