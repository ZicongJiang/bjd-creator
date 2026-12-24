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
    await page.getByRole('button', { name: '面壳 STL' }).click();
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

test('control lines, distribution and heat map follow each other, and survive undo, symmetry and saving', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
  await page.getByRole('button', { name: '正面' }).click();
  await page.getByLabel('前后', { exact: true }).fill('1.5');
  const canvas = page.locator('canvas');
  const dot = (id: string) => page.locator(`[data-handle="${id}"]`);
  const place = async (id: string): Promise<{ x: number; y: number }> => {
    const box = (await dot(id).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const drag = async (id: string, dx: number, dy: number): Promise<void> => {
    const { x, y } = await place(id);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y + dy / 2);
    await page.mouse.move(x + dx, y + dy);
    await page.mouse.up();
  };
  await expect(page.locator('.handle')).toHaveCount(10);

  // Moving the crossing carries the whole cross along, on both sides.
  const start = { c: await place('L:center'), r: await place('R:center'), v: await place('L:v1') };
  const before = await canvas.screenshot();
  await drag('L:center', -20, -30);
  const moved = { c: await place('L:center'), r: await place('R:center'), v: await place('L:v1') };
  expect(Math.hypot(moved.c.x - start.c.x + 20, moved.c.y - start.c.y + 30)).toBeLessThan(4);
  expect(Math.abs(moved.r.x - start.r.x - 20)).toBeLessThan(4);
  expect(moved.v.y).toBeLessThan(start.v.y - 10);
  expect(before.equals(await canvas.screenshot())).toBe(false);
  await page.getByRole('button', { name: '撤销' }).click();
  expect(Math.abs((await place('L:center')).x - start.c.x)).toBeLessThan(1);

  // One end changes length and direction. The straight line turns as a whole.
  const low = await place('L:v0');
  await drag('L:v1', 25, 10);
  expect((await place('L:v1')).x).toBeGreaterThan(start.v.x + 15);
  expect((await place('L:v0')).x).toBeLessThan(low.x - 3);

  // Each direction has its own distribution. The lines stay where they are.
  const inner = await place('L:h0');
  const plain = await canvas.screenshot();
  await page.getByLabel('横向分布').fill('0.4');
  await expect(page.getByTestId('half_h_L')).toHaveText('40%');
  await expect(page.getByTestId('half_v_L')).toHaveText('50%');
  await expect.poll(async () => plain.equals(await canvas.screenshot())).toBe(false);
  expect(Math.abs((await place('L:h0')).x - inner.x)).toBeLessThan(1);

  // Without symmetry only one side follows.
  await page.getByLabel('对称').uncheck();
  await page.getByLabel('横向分布右').fill('0.6');
  await expect(page.getByTestId('half_h_L')).toHaveText('40%');
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const saved = readFileSync(await (await waiting).path());
  await page.getByLabel('对称').check();
  await expect(page.getByTestId('half_h_L')).toHaveText('60%');
  await page.getByRole('button', { name: '重置' }).click();
  await expect(page.getByTestId('half_h_L')).toHaveText('80%');
  expect(Math.abs((await place('L:v1')).x - start.v.x)).toBeLessThan(1);
  await page.getByTestId('import-head-project').setInputFiles({ name: 'a.json', mimeType: 'application/json', buffer: saved });
  await expect(page.getByTestId('half_h_L')).toHaveText('40%');
  await expect(page.getByTestId('half_h_R')).toHaveText('60%');
  await expect(page.getByTestId('mm-browForward_L')).toHaveText('+1.50');

  // Files from the older version load with the default lines and say so.
  const old = JSON.parse(saved.toString());
  for (const lines of Object.values<any>(old.rig.regions)) { delete lines.h.half; delete lines.v.half; lines.range = 1; }
  await page.getByTestId('import-head-project').setInputFiles({ name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(old)) });
  await expect(page.getByRole('alert')).toContainText('旧版本');
  await expect(page.getByTestId('half_h_L')).toHaveText('80%');

  const coloured = await canvas.screenshot();
  await page.getByLabel('控制线和热力图').uncheck();
  await expect(page.locator('.handle')).toHaveCount(0);
  await expect.poll(async () => coloured.equals(await canvas.screenshot())).toBe(false);
  expect(errors).toEqual([]);
});

test('face and cap open together, stretch as one head and come apart', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
  await page.getByRole('button', { name: '侧面' }).click();
  const canvas = page.locator('canvas');
  const changes = async (act: () => Promise<unknown>): Promise<void> => {
    const before = await canvas.screenshot();
    await act();
    await expect.poll(async () => before.equals(await canvas.screenshot()), { timeout: 15_000 }).toBe(false);
  };
  await page.getByRole('button', { name: '整体' }).click();
  const mm = async (axis: string): Promise<number> => parseFloat((await page.getByTestId(`size-${axis}`).textContent())!);
  const before = { length: await mm('length'), width: await mm('width'), depth: await mm('depth') };
  await changes(() => page.getByLabel('长度').fill('1.1'));
  expect(await mm('length')).toBeCloseTo(before.length * 1.1, 0);
  expect(await mm('width')).toBe(before.width);
  await page.getByLabel('深度').fill('0.9');
  await changes(() => page.getByLabel('爆炸距离').fill('30'));

  await page.getByText('尺寸、检查和导出').click();
  const save = async (name: string): Promise<Buffer> => {
    const waiting = page.waitForEvent('download');
    await page.getByRole('button', { name, exact: true }).click();
    return readFileSync(await (await waiting).path());
  };
  await expect(page.getByTestId('head-check')).toContainText('未发现', { timeout: 15_000 });
  const boxes: ReturnType<typeof boundsOf>[] = [];
  for (const name of ['面壳 STL', '后盖 STL']) boxes.push(boundsOf(readBinaryStl(new Uint8Array(await save(name))).positions));
  // The files hold the assembled position, whatever the exploded view shows.
  const size = (k: number): number => Math.max(...boxes.map((b) => b.max[k]!)) - Math.min(...boxes.map((b) => b.min[k]!));
  expect(size(2)).toBeCloseTo(await mm('length'), 0);
  expect(size(1)).toBeCloseTo(await mm('depth'), 0);
  // Each part is a file of its own: one object, with faces that only use its own points.
  for (const [name, object] of [['面壳 OBJ', 'face'], ['后盖 OBJ', 'cap'], ['后盖控制网格', 'cap_cage']] as const) {
    const lines = (await save(name)).toString().split('\n');
    expect(lines.filter((l) => l.startsWith('o '))).toEqual([expect.stringMatching(new RegExp(`_${object}$`))]);
    const used = lines.filter((l) => l.startsWith('f ')).flatMap((l) => l.slice(2).split(' ').map(Number));
    expect(used.reduce((a, b) => Math.max(a, b), 0)).toBe(lines.filter((l) => l.startsWith('v ')).length);
  }

  const project = await save('保存');
  await page.getByRole('button', { name: '重置' }).click();
  expect(await mm('length')).toBe(before.length);
  await page.getByTestId('import-head-project').setInputFiles({ name: 'a.json', mimeType: 'application/json', buffer: project });
  await expect.poll(() => mm('length')).toBeCloseTo(before.length * 1.1, 0);
  expect(errors).toEqual([]);
});

test('structure: cut, connect, block bad parts, and survive save and undo', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
  const report = page.getByTestId('structure-check');
  const ready = { timeout: 40_000 };
  const setTo = async (label: string, value: string): Promise<void> => {
    const field = page.getByLabel(label, { exact: true }).locator('xpath=../input[@inputmode]');
    await field.fill(value);
    await field.press('Enter');
  };
  await page.getByRole('button', { name: '结构', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '结构分类' }).getByRole('button')).toHaveText(['眼槽未开放', '壁厚', '切割', '连接结构', 'S勾卡槽未开放']);

  // The connection waits for the cut to be accepted.
  await page.getByRole('button', { name: '连接结构' }).click();
  await expect(page.getByText('先在「切割」里确认切割')).toBeVisible();
  await page.getByRole('button', { name: '切割', exact: true }).click();
  await expect(report).toContainText('切割检查没有不合格项', ready);
  await setTo('位置偏移', '-10');
  await setTo('倾斜角度', '-15');
  await expect(report).toContainText('切割面避开双眼和颈部开口', ready);
  await expect(page.getByRole('button', { name: '确认切割' })).toBeDisabled();
  await page.getByRole('button', { name: '恢复默认值' }).click();
  await expect(report).toContainText('切割检查没有不合格项', ready);
  await page.getByRole('button', { name: '确认切割' }).click();
  await expect(report).toContainText('切割和连接结构检查没有不合格项，2 项壁厚提醒', ready);

  // Limits follow the other parameters and never change them.
  await page.getByRole('button', { name: '连接结构' }).click();
  await expect(page.getByLabel('磁铁座半径 r2')).toBeDisabled();
  await page.getByRole('button', { name: '壁厚', exact: true }).click();
  await setTo('前后壁厚 a2', '7');
  await page.getByRole('button', { name: '连接结构' }).click();
  await expect(page.getByLabel('磁铁座半径 r2')).toHaveAttribute('max', '5.5');
  await setTo('磁铁座半径 r2', '9');
  await expect(page.getByLabel('磁铁座半径 r2')).toHaveValue('4.5');

  // Export, save, undo, reset and import.
  await page.getByText('尺寸、检查和导出').click();
  const stl = page.getByRole('button', { name: '后盖 STL' });
  await expect(stl).toBeEnabled(ready);
  const save = async (name: string): Promise<Buffer> => {
    const waiting = page.waitForEvent('download');
    await page.getByRole('button', { name, exact: true }).click();
    return readFileSync(await (await waiting).path());
  };
  // The latches reach 1.5 mm past the cut, so the cap is no longer flat below.
  expect(boundsOf(readBinaryStl(new Uint8Array(await save('后盖 STL'))).positions).min[1]).toBeLessThan(-15);
  const project = await save('保存');
  expect(JSON.parse(project.toString()).rig.structure).toMatchObject({ a2: 7, confirmed: true });
  await page.getByRole('button', { name: '撤销' }).click();
  await page.getByRole('button', { name: '壁厚', exact: true }).click();
  await expect(page.getByLabel('前后壁厚 a2')).toHaveValue('6');
  await page.getByTestId('import-head-project').setInputFiles({ name: 'a.json', mimeType: 'application/json', buffer: project });
  await expect(page.getByLabel('前后壁厚 a2')).toHaveValue('7');
  const broken = Buffer.from(project.toString().replace('"a2": 7', '"a2": 4').replace('"a2":7', '"a2":4'));
  await page.getByTestId('import-head-project').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: broken });
  await expect(page.getByRole('alert')).toContainText('超出范围');

  // Shaping goes on as before, and the connection is checked again afterwards.
  await page.getByRole('button', { name: '捏脸' }).click();
  await page.getByLabel('前后', { exact: true }).fill('1');
  await expect(stl).toBeDisabled();
  await expect(stl).toBeEnabled(ready);
  expect(errors).toEqual([]);
});
