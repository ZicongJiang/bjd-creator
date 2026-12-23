import { readFileSync } from 'node:fs';
import { expect, test, type Download, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { boundsOf, readBinaryStl } from '../../web/src/core/stl';

const bytes = async (d: Download): Promise<Uint8Array> => new Uint8Array(readFileSync(await d.path()));

async function openFixture(page: Page, id: string): Promise<void> {
  await page.goto('./#models');
  await page.getByTestId(`open-${id}`).click();
}

async function check(page: Page): Promise<void> {
  await page.getByRole('button', { name: '开始检查' }).click();
  await expect(page.getByTestId('status')).toBeVisible({ timeout: 45_000 });
}

test('T02: the slider changes the exported STL', async ({ page }) => {
  await openFixture(page, 'T02-CUBE');
  for (const [value, width] of [['0', 20], ['0.5', 22], ['1', 24]] as const) {
    await page.getByLabel('宽度').fill(value);
    await expect(page.getByTestId('size')).toContainText(`${width}.00 × 20.00 × 20.00`);
    const waiting = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出 STL' }).click();
    const { min, max } = boundsOf(readBinaryStl(await bytes(await waiting)).positions);
    expect(Math.abs(max[0] - min[0] - width)).toBeLessThan(0.01);
    expect(Math.abs(max[1] - min[1] - 20)).toBeLessThan(0.01);
  }
});

test('T03: passes, exports two parts, and an edit expires the report', async ({ page }) => {
  const hosts = new Set<string>();
  const errors: string[] = [];
  page.on('request', (r) => { if (/^https?:/.test(r.url())) hosts.add(new URL(r.url()).host); });
  page.on('pageerror', (e) => errors.push(e.message));
  await openFixture(page, 'T03-SHELL');
  await check(page);
  await expect(page.getByTestId('status')).toContainText('数字检查通过，待试装');
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载两件 STL 和报告' }).click();
  const files = unzipSync(await bytes(await waiting));
  expect(Object.keys(files).sort()).toEqual(['README.txt', 'cap.stl', 'face.stl', 'project.json', 'report.json']);
  expect(readBinaryStl(files['face.stl']!).indices.length).toBeGreaterThan(1000);

  await page.getByRole('button', { name: '背面' }).click();
  await expect(page.getByTestId('report')).toBeVisible();
  await page.getByLabel('壳体宽度').fill('0.3');
  await expect(page.getByTestId('stale')).toBeVisible();
  await expect(page.getByTestId('report')).toHaveCount(0);
  expect([...hosts]).toEqual(['localhost:4319']);
  expect(errors).toEqual([]);
});

test('T03: an oversized key shows a clash and withholds the STL', async ({ page }) => {
  await openFixture(page, 'T03-SHELL');
  await page.getByLabel('定位键宽度').fill('7');
  await expect(page.locator('.clash')).toBeVisible();
  await check(page);
  await expect(page.getByTestId('status')).toContainText('存在阻断项');
  await expect(page.locator('[data-check="collision.face-cap"]')).toHaveClass('fail');
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载诊断报告（不含 STL）' }).click();
  expect(Object.keys(unzipSync(await bytes(await waiting))).some((n) => n.endsWith('.stl'))).toBe(false);
});

test('T03: cancel keeps the design editable, and editing stops a running check', async ({ page }) => {
  await openFixture(page, 'T03-SHELL');
  await page.getByRole('button', { name: '开始检查' }).click();
  await expect(page.getByTestId('progress')).toContainText('检查');
  await page.getByRole('button', { name: '取消' }).click();
  await expect(page.getByTestId('message')).toContainText('已取消');
  await page.getByLabel('孔距').fill('0.4');
  await expect(page.getByTestId('value-eyeSpacing')).toHaveText('0.40');

  await page.getByRole('button', { name: '开始检查' }).click();
  await expect(page.getByTestId('progress')).toContainText('检查');
  await page.getByLabel('孔距').fill('-0.2');
  await expect(page.getByTestId('message')).toContainText('之前的检查已停止');
  await page.waitForTimeout(8000);
  await expect(page.getByTestId('report')).toHaveCount(0);
});

test('one drag is one undo step, and a bad import keeps the project', async ({ page }) => {
  await openFixture(page, 'T03-SHELL');
  const box = (await page.getByLabel('壳体宽度').boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, y, { steps: 6 });
  await page.mouse.move(box.x + box.width * 0.8, y, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId('value-headWidth')).not.toHaveText('0.00');
  await page.getByRole('button', { name: '撤销' }).click();
  await expect(page.getByTestId('value-headWidth')).toHaveText('0.00');
  await expect(page.getByRole('button', { name: '撤销' })).toBeDisabled();
  await page.getByRole('button', { name: '重做' }).click();
  const kept = await page.getByTestId('value-headWidth').textContent();

  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: '保存工程' }).click();
  const saved = Buffer.from(await bytes(await waiting));
  await page.getByTestId('import').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"schemaVersion":9}') });
  await expect(page.getByRole('alert')).toContainText('导入失败');
  await expect(page.getByTestId('value-headWidth')).toHaveText(kept!);
  await page.getByRole('button', { name: '返回' }).click();
  await page.getByTestId('import').setInputFiles({ name: 'ok.json', mimeType: 'application/json', buffer: saved });
  await expect(page.getByTestId('value-headWidth')).toHaveText(kept!);
});
