import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { boundsOf, readBinaryStl } from '../../web/src/core/stl';
import { blockRig } from '../head-helper';

test('a local head package opens, follows the brow slider and exports the change', async ({ page }) => {
  const hosts = new Set<string>();
  page.on('request', (r) => { if (/^https?:/.test(r.url())) hosts.add(new URL(r.url()).host); });
  await page.goto('./');
  await page.getByTestId('open-rig').setInputFiles({
    name: 'block.rig.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(blockRig())),
  });
  const frontOf = async (): Promise<number> => {
    await expect(page.getByTestId('head-check')).toContainText('未发现');
    const waiting = page.waitForEvent('download');
    await page.getByRole('button', { name: '精细 STL' }).click();
    return boundsOf(readBinaryStl(new Uint8Array(readFileSync(await (await waiting).path()))).positions).min[1];
  };
  const before = await frontOf();
  await page.getByLabel('前后').fill('2');
  await expect(page.getByTestId('mm-browForward_L')).toHaveText('+2.00');
  const after = await frontOf();
  expect(before - after).toBeGreaterThan(0.5);

  await page.getByRole('button', { name: '分开调左右' }).click();
  await page.getByLabel('前后左').fill('1');
  await expect(page.getByTestId('mm-browForward_R')).toHaveText('+2.00');
  await page.getByRole('button', { name: '用右侧对称' }).click();
  await expect(page.getByTestId('mm-browForward_L')).toHaveText('+2.00');
  await page.getByRole('button', { name: '撤销' }).click();
  await expect(page.getByTestId('mm-browForward_L')).toHaveText('+1.00');
  expect([...hosts]).toEqual(['localhost:4319']);
});

test('the published head opens from the start page', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: /青岚/ }).click();
  await expect(page.getByTestId('head-check')).toContainText('未发现', { timeout: 15_000 });
  await page.getByLabel('上下').fill('1');
  await expect(page.getByTestId('mm-browUp_L')).toHaveText('+1.00');
});
