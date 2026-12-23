import cube from '../../public/assets/T02-CUBE.glb?inline';

const INLINE: Record<string, string> = { 'assets/T02-CUBE.glb': cube };

export function assetUrl(path: string): string {
  const url = INLINE[path];
  if (!url) throw new Error(`asset ${path} is not in the standalone page`);
  return url;
}
