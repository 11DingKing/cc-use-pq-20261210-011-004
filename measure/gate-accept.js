import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { service } from '../dispatch/server.js';
import { browserWindow } from './window.js';

async function call(origin, body, operation = randomUUID()) {
  const response = await fetch(origin + '/api/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Water-Operation': operation },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
async function json(origin, path) {
  const response = await fetch(origin + path);
  return { status: response.status, body: await response.json() };
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? undefined,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const local = service(resolve('dist', 'split'));
await new Promise(done => local.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + local.address().port;
const driver = await browserWindow(browser, true);   // 390px 司机手机（V3）
const gate = await browserWindow(browser, true);     // 390px 两端值勤看板
const desk = await browserWindow(browser, false);   // 宽屏调度台全图
let rev = 0;
const act = async body => {
  const result = await call(origin, { revision: rev, note: '验收现场办理', ...body });
  assert.ok(result.status === 201 || result.status === 200, JSON.stringify(result));
  rev = result.body.revision;
  return result.body;
};

try {
  // 场景：A=T0001 窄道轻车 V1 满载上山，已进入青石坡且计划窗口已过、未确认驶出；
  // B=T0002 机动三轮 V3 送 N4 后下山，在坡顶 G1 报到等待对向放行。
  await act({ action: 'reserve', plot: 'N1', vehicle: 'V1', slot: 0, liters: 200, note: '青石坡首趟上山' });
  await act({ action: 'draw', id: 'T0001', at: 3, note: '井边装水' });
  await act({ action: 'reserve', plot: 'N4', vehicle: 'V3', slot: 30, liters: 120, note: '石湾保苗' });
  await act({ action: 'gate.arrive', id: 'T0001', leg: 'out', at: 6, note: 'A 到 G0 报到' });
  await act({ action: 'gate.release', id: 'T0001', leg: 'out', at: 7, note: 'G0 放行 A' });
  await act({ action: 'gate.enter', id: 'T0001', leg: 'out', at: 20, note: 'A 进入青石坡' });
  await act({ action: 'draw', id: 'T0002', at: 32, note: 'B 井边装水' });
  await act({ action: 'deliver', id: 'T0002', at: 52, actual: 110, note: 'N4 实送 110' });
  await act({ action: 'gate.arrive', id: 'T0002', leg: 'back', at: 58, note: 'B 到 G1 下山报到' });

  // 1) 390px 清缓存重开司机页：从导航到当前状态可读，脚本+接口线路传输合计 ≤ 15 KiB
  await driver.phase('重连恢复后当前状态可读-15KiB', async () => {
    const cdp = await driver.page.context().newCDPSession(driver.page);
    await cdp.send('Network.clearBrowserCache');
    await driver.page.goto(origin + '/mobile/V3');
    await driver.page.getByRole('heading', { name: '鞍口成林带' }).waitFor();
    // 手机页头部只显示站名，不得把布尔占位渲染成 “false”
    assert.equal((await driver.page.locator('#masthead').innerText()).trim(), '山地补水');
    await driver.page.getByText(/计划结束不等于空路/).waitFor({ timeout: 10000 });
    await driver.page.getByText('等待放行').first().waitFor();
  });

  // 2) G1 值勤尝试放行 B：事实锁拒绝，看板显示原因，卡片仍在待放行
  await gate.phase('G1 放行被未驶出事实拒绝', async () => {
    await gate.page.goto(origin + '/gate/G1');
    await gate.page.getByRole('heading', { name: /青石坡卡口/ }).waitFor();
    const card = gate.page.locator('.gate-card[data-passage="T0002-back"]');
    await card.waitFor();
    await card.getByLabel('现场分钟').fill('61');
    await card.getByLabel('卡口说明').fill('G1 尝试放行 B');
    await card.getByRole('button', { name: '放行', exact: true }).click();
    await gate.page.getByText(/未确认驶出/).first().waitFor({ timeout: 10000 });
    await card.getByRole('button', { name: '放行', exact: true }).waitFor();
  });

  // 3) 手机断网；节点侧由 G1 确认 A 驶出；恢复网络后司机页自动核对到最新等待状态
  await driver.phase('断线重连自动显示最新等待状态', async () => {
    await driver.offline(true);
    await driver.page.waitForFunction(() => navigator.onLine === false, null, { timeout: 5000 });
    await act({ action: 'gate.exit', id: 'T0001', leg: 'out', at: 60, note: 'G1 确认 A 驶出' });
    await driver.offline(false);
    await driver.page.waitForFunction(() => navigator.onLine === true, null, { timeout: 5000 });
    await driver.page.getByText(/当前没有未确认驶出的车辆/).waitFor({ timeout: 12000 });
  });

  // 4) G1 看板依据新事实放行 B 并登记进入
  await gate.phase('G1 依据驶出事实放行 B 并登记进入', async () => {
    await gate.page.goto(origin + '/gate/G1');
    await gate.page.getByRole('heading', { name: /青石坡卡口/ }).waitFor();
    const card = gate.page.locator('.gate-card[data-passage="T0002-back"]');
    await card.waitFor();
    await card.getByLabel('现场分钟').fill('61');
    await card.getByLabel('卡口说明').fill('A 已驶出，G1 放行 B 下山');
    await card.getByRole('button', { name: '放行', exact: true }).click();
    await card.locator('button[data-action="gate.enter"]').waitFor();
    await card.getByLabel('现场分钟').fill('62');
    await card.getByLabel('卡口说明').fill('G1 登记 B 进入窄段');
    await card.getByRole('button', { name: '确认进入窄段' }).click();
    await card.waitFor({ state: 'detached', timeout: 10000 });
  });

  // 5) 司机看到 B 已在窄段内
  await driver.phase('司机看到段内行驶状态和原因', async () => {
    await driver.page.goto(origin + '/mobile/V3');
    await driver.page.getByText(/进入青石坡窄段/).waitFor({ timeout: 10000 });
  });

  // 6) G0 看板确认 B 驶出，路段清空
  await gate.phase('G0 确认 B 驶出后路段清空', async () => {
    await gate.page.goto(origin + '/gate/G0');
    await gate.page.getByRole('heading', { name: /井口岔道卡口/ }).waitFor();
    const card = gate.page.locator('.gate-card[data-passage="T0002-back"]');
    await card.getByRole('button', { name: '确认驶出' }).waitFor();
    await card.getByLabel('现场分钟').fill('71');
    await card.getByLabel('卡口说明').fill('G0 确认 B 驶出窄段');
    await card.getByRole('button', { name: '确认驶出' }).click();
    await gate.page.getByText('青石坡窄段当前空闲').waitFor({ timeout: 10000 });
  });

  // 7) 司机看到驶出确认；随后回井结清，手机回到暂无待办
  await driver.phase('司机看到驶出确认并在结清后回到待办', async () => {
    await driver.page.goto(origin + '/mobile/V3');
    await driver.page.getByText(/确认驶出青石坡/).waitFor({ timeout: 10000 });
    const section = await json(origin, '/api/section');
    rev = section.body.revision;
    await act({ action: 'settle', id: 'T0002', at: 76, back: 10, note: 'B 回井清点余 10 升' });
    await driver.page.goto(origin + '/mobile/V3');
    await driver.page.getByRole('heading', { name: '暂无待办' }).waitFor({ timeout: 10000 });
  });

  // 8) 调度端宽屏：配水台有全段现场盒与卡口入口；全图可展开且高亮受限段；全段看板可达
  await desk.phase('调度端看全图与全段看板', async () => {
    await desk.page.goto(origin + '/');
    await desk.page.getByRole('heading', { name: '北梁养护站' }).waitFor();
    await desk.page.getByText('青石坡单车道 · 现场放行').waitFor();
    await desk.page.getByRole('link', { name: '青石坡全段看板' }).first().waitFor();
    await desk.page.goto(origin + '/qingshipo');
    await desk.page.getByRole('heading', { name: /全段值勤/ }).waitFor();
    await desk.page.goto(origin + '/map?trip=T0001');
    await desk.page.getByRole('table', { name: '推荐路线' }).waitFor();
    await desk.page.getByText('青石坡受限路段').waitFor();
    await desk.page.getByRole('button', { name: '展开山路图' }).click();
    await desk.page.getByRole('img', { name: '补水路线示意图' }).waitFor();
  });

  const driverReport = await driver.report();
  const gateReport = await gate.report();
  const deskReport = await desk.report();
  assert.deepEqual(driverReport.error, []);
  assert.deepEqual(gateReport.error, []);
  assert.deepEqual(deskReport.error, []);
  for (const report of [driverReport, gateReport]) {
    for (const phase of report.phases) assert.ok(!phase.overflow, '390px 横向溢出: ' + phase.name);
  }
  const budgetPhase = driverReport.phases.find(phase => phase.name.includes('15KiB'));
  assert.ok(budgetPhase, '缺少 15KiB 计量阶段');
  const budget = budgetPhase.scripts.transfer + budgetPhase.data.transfer;
  const manifest = JSON.parse(await readFile(resolve('dist/split/manifest.json'), 'utf8'));
  assert.deepEqual(budgetPhase.scripts.runs.map(row => row.path), [manifest.entry]);
  assert.deepEqual(budgetPhase.data.runs.map(row => row.path), ['/api/vehicle/V3']);
  assert.ok(budget <= 15 * 1024, '重连可读线路传输 ' + budget + ' 字节超过 15 KiB');

  const totals = (await json(origin, '/api/desk')).body.figures;
  // A 仍车载 200（未送达）；B 取 120、实送 110、回井 10，损耗 0，少送的 10 升恢复为需求
  assert.equal(totals.delivered, 110);
  assert.equal(totals.lost, 0);
  assert.equal(totals.cargo, 200);
  assert.equal(totals.stock, 1320 - 200 - 120 + 10);
  assert.equal(totals.usable, totals.stock); // 无待取水预约

  console.log(JSON.stringify({
    chromium: browser.version(),
    budgetBytes: budget,
    budgetKiB: Number((budget / 1024).toFixed(2)),
    budgetPhase: { scripts: budgetPhase.scripts, data: budgetPhase.data },
    compactPhases: driverReport.phases.map(p => ({ name: p.name, overflow: p.overflow, cls: p.cls, long: p.long })),
    gatePhases: gateReport.phases.map(p => ({ name: p.name, overflow: p.overflow })),
    totals,
  }, null, 2));
} finally {
  await Promise.all([driver.close(), gate.close(), desk.close()]);
  browser.close();
  local.closeAllConnections();
  await new Promise(done => local.close(done));
}
