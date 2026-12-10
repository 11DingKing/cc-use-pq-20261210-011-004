import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { test } from 'node:test';
import { freshDay, record } from '../dispatch/shift.js';
import { vehicleSnapshot, deskSnapshot, mapSnapshot } from '../dispatch/readout.js';
import { settlement } from '../dispatch/settlement.js';
import {
  gateSnapshot, sectionSnapshot, alternativeLeg, holderOf,
} from '../dispatch/gate.js';
import { allocation, quote } from '../dispatch/candidates.js';
import { buildAll } from '../measure/build.js';
import { service } from '../dispatch/server.js';

const reserveA = { action: 'reserve', plot: 'N1', vehicle: 'V1', slot: 0, liters: 200, note: '青石坡首趟上山' };

function act(day, body) {
  const result = record(day, { revision: day.revision, note: '当班现场办理', ...body });
  return result.day;
}
function book(day = freshDay(), fields = {}) {
  return act(day, { ...reserveA, ...fields });
}
function expectRefusal(fn, code) {
  assert.throws(fn, error => error.code === code, 'expected refusal ' + code);
}

test('预约为经过青石坡的去回腿排出事实无关的计划窗口', () => {
  const day = book();
  const out = day.passages['T0001-out'];
  const back = day.passages['T0001-back'];
  assert.equal(out.section, 'QS');
  assert.equal(out.road, 'b');
  assert.equal(out.dir, 'up');
  assert.equal(out.entryGate, 'G0');
  assert.equal(out.exitGate, 'G1');
  assert.deepEqual([out.planStart, out.planEnd], [10, 19]);
  assert.equal(back.dir, 'down');
  assert.equal(back.entryGate, 'G1');
  assert.equal(back.exitGate, 'G0');
  assert.deepEqual([back.planStart, back.planEnd], [67, 76]);
  assert.equal(sectionSnapshot(day).lane.state, 'free');
  const board = gateSnapshot(day, 'G0');
  assert.equal(board.gate.id, 'G0');
  assert.equal(board.groups.arrivals.length, 0); // 尚未取水，不能登记到达
  // 不走 b 的大车不产生通行记录
  const wide = book(freshDay(), { plot: 'N1', vehicle: 'V2', liters: 420 });
  assert.deepEqual(Object.keys(wide.passages), []);
  assert.equal(vehicleSnapshot(wide, 'V2').gate.usesSection, false);
});

test('进入后未确认驶出，即使计划窗口已过，对向放行仍被事实锁拒绝', () => {
  let day = book();
  day = act(day, { action: 'draw', id: 'T0001', at: 3 });
  day = book(day, { action: 'reserve', plot: 'N4', vehicle: 'V3', slot: 30, liters: 120, note: '石湾保苗' });
  // A 上山通过青石坡：报到 6、放行 7、进入 20（计划 10–19 已结束）
  day = act(day, { action: 'gate.arrive', id: 'T0001', leg: 'out', at: 6, note: 'G0 登记 A 到达' });
  day = act(day, { action: 'gate.release', id: 'T0001', leg: 'out', at: 7, note: 'G0 放行 A' });
  day = act(day, { action: 'gate.enter', id: 'T0001', leg: 'out', at: 20, note: 'A 进入窄段' });
  assert.equal(holderOf(day).trip, 'T0001');
  // B 完成取水与送达，在坡顶 G1 登记下山报到
  day = act(day, { action: 'draw', id: 'T0002', at: 32 });
  day = act(day, { action: 'deliver', id: 'T0002', at: 52, actual: 110, note: 'N4 实送 110' });
  day = act(day, { action: 'gate.arrive', id: 'T0002', leg: 'back', at: 58, note: 'G1 登记 B 下山到达' });
  const driverB = vehicleSnapshot(day, 'V3');
  assert.equal(driverB.gate.phase, 'waiting');
  assert.match(driverB.gate.advice.text, /T0001/);
  assert.match(driverB.gate.advice.text, /计划结束不等于空路/);
  assert.equal(driverB.gate.advice.choice, 'wait');
  // 对向 G1 放行必须被拒
  expectRefusal(() => act(day, { action: 'gate.release', id: 'T0002', leg: 'back', at: 59, note: 'G1 拟放行 B' }), 'lane-busy');
  const boardG1 = gateSnapshot(day, 'G1');
  assert.equal(boardG1.lane.state, 'held');
  assert.equal(boardG1.groups.waiting[0].trip, 'T0002');
  // 另一端确认 A 驶出后，B 才能办理
  day = act(day, { action: 'gate.exit', id: 'T0001', leg: 'out', at: 60, note: 'G1 确认 A 驶出' });
  assert.equal(sectionSnapshot(day).lane.state, 'free');
  day = act(day, { action: 'gate.release', id: 'T0002', leg: 'back', at: 61, note: 'G1 放行 B' });
  day = act(day, { action: 'gate.enter', id: 'T0002', leg: 'back', at: 62, note: 'B 进入下行窄段' });
  day = act(day, { action: 'gate.exit', id: 'T0002', leg: 'back', at: 71, note: 'G0 确认 B 驶出' });
  assert.equal(day.passages['T0002-back'].phase, 'done');
  assert.equal(gateSnapshot(day, 'G0').groups.emerging.length, 0);
});

test('另一端新报回程时间不会作废先前开行的车，已装水始终归该车', () => {
  let day = book();
  day = act(day, { action: 'draw', id: 'T0001', at: 3 });
  day = act(day, { action: 'gate.arrive', id: 'T0001', leg: 'out', at: 6 });
  day = act(day, { action: 'gate.release', id: 'T0001', leg: 'out', at: 7 });
  day = act(day, { action: 'gate.enter', id: 'T0001', leg: 'out', at: 9 });
  const cargoBefore = day.trips.T0001.cargo;
  // 另一端（不同车辆、走合规宽路）新排并办理一趟返/送行程，报告较晚的现场时间
  day = book(day, { plot: 'N2', vehicle: 'V2', slot: 80, liters: 120, note: '西坡补栽大车绕行' });
  day = act(day, { action: 'draw', id: 'T0002', at: 83 });
  day = act(day, { action: 'deliver', id: 'T0002', at: 130, actual: 120, note: 'N2 送足' });
  assert.equal(day.trips.T0001.status, 'loaded');
  assert.equal(day.trips.T0001.cargo, cargoBefore);
  assert.equal(day.passages['T0001-out'].phase, 'inside');
  assert.equal(holderOf(day).trip, 'T0001');
  assert.equal(deskSnapshot(day).section.lane.holder.trip, 'T0001');
  const statement = settlement(day, 'T0001');
  const outRow = statement.passages.find(p => p.leg === 'out');
  assert.equal(outRow.phase, 'inside');
  assert.equal(outRow.enterAt, 9);
});

test('等待建议同时给出原地等待与合规绕行，登记绕行后释放该通行', () => {
  let day = book();
  const altOut = alternativeLeg(day.trips.T0001, 'out');
  assert.deepEqual(altOut.nodes, ['W0', 'G0', 'G2', 'G3', 'N1']);
  assert.equal(altOut.minutes, 39);
  assert.equal(altOut.extra, 10);
  const altBack = alternativeLeg(day.trips.T0001, 'back');
  assert.equal(altBack.minutes, 39);
  // V3 从 N4 下山时只能经 N4-G2-G0 合规绕行
  let v3 = book(freshDay(), { plot: 'N4', vehicle: 'V3', slot: 30, liters: 120 });
  const altV3 = alternativeLeg(v3.trips.T0001, 'back');
  assert.deepEqual(altV3.nodes, ['N4', 'G2', 'G0', 'W0']);
  assert.equal(altV3.extra, 6);

  day = act(day, { action: 'draw', id: 'T0001', at: 3 });
  day = act(day, { action: 'gate.arrive', id: 'T0001', leg: 'out', at: 6 });
  const waitingView = vehicleSnapshot(day, 'V1').gate;
  assert.equal(waitingView.advice.choice, 'ready');
  assert.ok(waitingView.advice.detour.names.includes('缓坡转台'));
  day = act(day, { action: 'gate.divert', id: 'T0001', leg: 'out', at: 8, note: '窄段排队久，改走 G2 合规路' });
  assert.equal(day.passages['T0001-out'].phase, 'bypassed');
  assert.equal(day.passages['T0001-out'].detour.minutes, 39);
  assert.equal(sectionSnapshot(day).lane.state, 'free');
  assert.equal(gateSnapshot(day, 'G0').groups.waiting.length, 0);
});

test('撤回预约连带取消未开始的通行计划，结算可查通行表', () => {
  let day = book();
  day = act(day, { action: 'cancel', id: 'T0001', at: 5, note: '窗口不合适撤回' });
  assert.equal(day.passages['T0001-out'].phase, 'cancelled');
  assert.equal(gateSnapshot(day, 'G0').groups.arrivals.length, 0);
  const statement = settlement(day, 'T0001');
  assert.equal(statement.passages.length, 2);
  assert.ok(statement.findings.some(row => row.kind === 'released'));
});

test('配水报价携带青石坡计划窗口与跨车重叠提示和错峰建议，推荐仍优先旱情', () => {
  const day = book(); // T0001 N1 V1 slot0 占用 QS 计划 [10,19]/[67,76]
  // 同车再报 N2：车辆串行把建议取水顺延到 80，青石坡窗口随之后移
  const quoteRow = quote(day, { plot: 'N2', vehicle: 'V1', from: 0 });
  assert.equal(quoteRow.reason, null);
  assert.equal(quoteRow.at, 80);
  assert.equal(quoteRow.section.uses, true);
  assert.deepEqual([quoteRow.section.out.planStart, quoteRow.section.out.planEnd], [90, 99]);
  // 另一辆车 V3 报 N4 同一起点：QS 上山窗口与 T0001 计划重叠，给出错峰分钟
  const cross = quote(day, { plot: 'N4', vehicle: 'V3', from: 0 });
  assert.equal(cross.reason, null);
  assert.deepEqual([cross.section.out.planStart, cross.section.out.planEnd], [10, 19]);
  assert.ok(cross.section.conflicts.some(row => row.trip === 'T0001' && row.atLeg === 'out'));
  assert.equal(cross.section.suggestAt, 9);
  // 全新班次的首选仍是旱情最重的 N1 + 不走窄段的大车 V2
  const allocationView = allocation(freshDay());
  assert.equal(allocationView.recommendation.plot, 'N1');
  assert.equal(allocationView.recommendation.vehicle, 'V2');
  const map = mapSnapshot(day, 'T0001');
  assert.equal(map.section.road, 'b');
  assert.equal(map.passages.length, 2);
});

test('HTTP 卡口契约、ETag、别名动作与 15KiB 线路预算代理', async () => {
  const base = await mkdtemp(join(tmpdir(), 'ridge-gate-http-'));
  const instance = service(join(base, 'split')).listen(0, '127.0.0.1');
  await once(instance, 'listening');
  const origin = 'http://127.0.0.1:' + instance.address().port;
  const get = (path, opts) => fetch(origin + path, opts);
  const post = async (operation, body) => {
    const response = await get('/api/actions', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Water-Operation': operation },
      body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  try {
    const board0 = await (await get('/api/gate?gate=G1')).json();
    assert.equal(board0.gate.id, 'G1');
    const etag = (await get('/api/gate?gate=G1')).headers.get('etag');
    const cached = await get('/api/gate?gate=G1', { headers: { 'If-None-Match': etag } });
    assert.equal(cached.status, 304);
    assert.equal((await get('/api/gate?gate=G9')).status, 404);
    assert.equal((await get('/api/section')).status, 200);
    assert.equal((await get('/api/qingshipo')).status, 200);

    let rev = 0;
    let opSeq = 0;
    const actHttp = async body => {
      opSeq += 1;
      const r = await post('gate-test-op-' + opSeq + '-' + Math.random().toString(36).slice(2, 8),
        { revision: rev, note: 'HTTP 现场办理', ...body });
      assert.ok(r.status === 201 || r.status === 200, JSON.stringify(r));
      rev = r.body.revision;
      return r.body;
    };
    await actHttp({ action: 'reserve', plot: 'N1', vehicle: 'V1', slot: 0, liters: 200, note: 'HTTP 首趟' });
    await actHttp({ action: 'draw', id: 'T0001', at: 3 });
    await actHttp({ action: 'gate.arrive', id: 'T0001', leg: 'out', at: 6 });
    await actHttp({ action: 'gate.release', id: 'T0001', leg: 'out', at: 7 });
    await actHttp({ action: 'gate.enter', id: 'T0001', leg: 'out', at: 9 });
    // 别名动作同样可用：passage.* 指向同一状态机
    const alias = await post('alias-op-1', { revision: rev, action: 'passage.exit', id: 'T0001', leg: 'out', at: 12, note: '别名确认驶出' });
    assert.equal(alias.status, 201);
    rev = alias.body.revision;
    const vehicle = await (await get('/api/vehicle/V1')).json();
    assert.equal(vehicle.gate.phase, 'done');
    assert.equal(vehicle.gate.exitAt, 12);
    const board = await (await get('/api/gate?gate=G1')).json();
    assert.equal(board.lane.state, 'free');
    const csv = await (await get('/api/water.csv?trip=T0001')).text();
    assert.match(csv, /确认驶出/);
    assert.match(csv, /别名确认驶出/);
    assert.match(csv, /卡口报到/);

    const built = await buildAll(base);
    const entry = built.split.files.find(row => row.href === built.split.entry);
    const gateChunk = built.split.files.find(row => row.source.includes('handheld/gate-view.js'));
    assert.ok(gateChunk);
    const page = await get('/gate/G0');
    assert.equal(page.status, 200);
    assert.match(await page.text(), new RegExp(entry.href.replace(/[./]/g, '\\$&')));
    const chunkResponse = await get(gateChunk.href);
    assert.equal(chunkResponse.status, 200);
    assert.match(chunkResponse.headers.get('content-type'), /javascript/);

    // 15 KiB 预算的服务端代理：拆分入口按 br 传输 + 本车快照 JSON + 响应头余量
    const snapshotBytes = Buffer.byteLength(JSON.stringify(vehicle));
    const wireProxy = entry.brotli + snapshotBytes + 900;
    assert.ok(wireProxy <= 15 * 1024, 'reconnect wire proxy ' + wireProxy + ' exceeds 15KiB');
    assert.ok(entry.bytes < 13000, 'mobile entry grew too large: ' + entry.bytes);
  } finally {
    await new Promise(done => instance.close(done));
    await rm(base, { recursive: true, force: true });
  }
});
