import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { boundsOf, readBinaryStl } from '../../web/src/core/stl';
import { blockRig } from '../head-helper';

test('a local head package opens, follows the brow slider and exports the change', async ({ page }) => {
  const hosts = new Set<string>();
  page.on('request', (r) => { if (/^https?:/.test(r.url())) hosts.add(new URL(r.url()).host); });
  await page.goto('./#models');
  await page.getByTestId('open-rig').setInputFiles({
    name: 'block.rig.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(blockRig())),
  });
  await page.getByText('尺寸、检查和导出').click();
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

  await page.getByLabel('对称').uncheck();
  await page.getByLabel('前后左').fill('0.5');
  await page.getByLabel('前后右').fill('1');
  await expect(page.getByTestId('mm-browForward_L')).toHaveText('+0.50');
  await page.getByLabel('对称').check();
  await expect(page.getByTestId('mm-browForward_L')).toHaveText('+1.00');
  await page.getByRole('button', { name: '撤销' }).click();
  await expect(page.getByTestId('mm-browForward_L')).toHaveText('+0.50');
  expect([...hosts]).toEqual(['localhost:4319']);
});

test('the site opens on the published head, and every bar control works', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
  await expect(page.getByRole('heading', { name: '当前选择：眉骨' })).toBeVisible();
  const canvas = page.locator('canvas');
  const up = page.getByTestId('mm-browUp_L');
  const changes = async (act: () => Promise<unknown>): Promise<void> => {
    const before = await canvas.screenshot();
    await act();
    await expect.poll(async () => before.equals(await canvas.screenshot()), { timeout: 15_000 }).toBe(false);
  };
  for (const name of ['正面', '侧面', '45°', '后面', '正面']) {
    await changes(() => page.getByRole('button', { name, exact: true }).click());
  }
  await changes(() => page.getByLabel('线框').check());
  await page.getByLabel('线框').uncheck();
  await changes(() => page.getByLabel('预览精度').selectOption('低'));
  await changes(() => page.getByLabel('预览精度').selectOption('高'));
  await page.getByLabel('预览精度').selectOption('标准');

  await changes(() => page.getByLabel('高低').fill('1'));
  await expect(up).toHaveText('+1.00');
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const saved = readFileSync(await (await waiting).path());
  await page.getByRole('button', { name: '重置' }).click();
  await expect(up).toHaveText('0.00');
  await page.getByRole('button', { name: '撤销' }).click();
  await expect(up).toHaveText('+1.00');
  await page.getByRole('button', { name: '重做' }).click();
  await expect(up).toHaveText('0.00');
  await page.getByTestId('import-head-project').setInputFiles({ name: 'a.json', mimeType: 'application/json', buffer: saved });
  await expect(up).toHaveText('+1.00');
  await page.getByTestId('import-head-project').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(page.getByRole('alert')).toContainText('导入失败');

  await page.getByRole('button', { name: /^鼻/ }).click();
  await expect(page.getByText('这一类还不能调整')).toBeVisible();
  await page.getByRole('button', { name: '骨相' }).click();
  await page.getByText('尺寸、检查和导出').click();
  await expect(page.getByTestId('head-check')).toContainText('未发现', { timeout: 15_000 });
  await page.getByRole('link', { name: '其他模型和测试件' }).click();
  await page.getByRole('link', { name: '返回青岚头模' }).click();
  await expect(up).toHaveText('+1.00');
  expect(errors).toEqual([]);
});
