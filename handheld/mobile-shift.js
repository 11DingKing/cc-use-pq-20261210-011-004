import { anchor, box, button, field, h, number, status, submit, time } from './dom.js';
import { api, send } from './transport.js';

function actionForm(snapshot, step, submitAction) {
  const timeBox = number('at', step.from, step.from, step.to ?? 1440);
  const remark = h('input', { name: 'note', maxlength: 100, required: true });
  const amount = step.key ? number('liters', step.max, 0, step.max) : null;
  const go = button(step.name, 'submit');
  const form = h('form', {},
    field('现场分钟', timeBox),
    amount && field(step.key === 'actual' ? '实送升数' : '回井升数', amount),
    field('办理说明', remark), go);
  submit(form, go, data => submitAction({
    action: step.id, revision: snapshot.revision, id: snapshot.trip.id,
    at: Number(data.get('at')), note: data.get('note'),
    ...(step.key ? { [step.key]: Number(data.get('liters')) } : {}),
  }));
  return form;
}

function gateCard(snapshot, submitAction) {
  const gate = snapshot.gate;
  if (!gate || gate.usesSection === false) return null;
  const advice = gate.advice ?? {};
  const blocked = gate.phase === 'waiting' && advice.choice === 'wait';
  const tone = gate.phase === 'inside' || blocked || gate.phase === 'planned-blocked';
  const children = [
    h('h2', {}, '青石坡单车道 · ' + gate.phaseName),
    h('p', { class: 'phase' }, gate.dirLabel + ' · 计划 ' + time(gate.planStart) + '–' + time(gate.planEnd)),
    h('p', { class: tone ? 'error' : 'feedback', role: 'status' }, advice.text || ''),
  ];
  if (advice.detour) {
    children.push(h('p', { class: 'minor' }, '合规道路备选：' + advice.detour.names.join(' → ')
      + '（' + advice.detour.minutes + ' 分钟，比原路线多 ' + advice.detour.extra + ' 分钟）。'));
  }
  if (gate.canArrive) {
    const arrive = button('到达卡口，请求放行');
    arrive.addEventListener('click', () => submitAction({
      action: 'gate.arrive', revision: snapshot.revision, id: snapshot.trip.id, leg: gate.leg,
      at: snapshot.minute, note: '司机到达青石坡' + (gate.leg === 'out' ? '下口' : '上口') + '卡口报到',
    }));
    children.push(h('div', { class: 'actions' }, arrive,
      h('span', { class: 'minor' }, '也可由卡口值勤代为登记。')));
  }
  return box(...children);
}

function tripCard(snapshot, submitAction) {
  const trip = snapshot.trip;
  if (!trip) return box(h('h2', {}, '暂无待办'), h('p', {}, '井边完成预约后会在此显示。'));
  return box(h('h2', {}, trip.plotName), h('p', { class: 'phase' }, trip.phase + ' · ' + trip.id),
    h('dl', { class: 'inline' }, [
      ['预约', trip.liters + ' 升'], ['车载', trip.cargo + ' 升'], ['实送', trip.actual + ' 升'], ['取水窗口', time(trip.slot)],
    ].map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value)))),
    h('p', { class: 'minor' }, trip.route.join(' → ')),
    trip.actions[0]?.to !== undefined && h('p', { class: 'minor' },
      '本趟可从 ' + time(trip.actions[0].from) + ' 取水，最迟 ' + time(trip.actions[0].to) + '。'),
    trip.actions.length ? actionForm(snapshot, trip.actions[0], submitAction)
      : status('取水窗口已过，请由井边撤回后另约。', true));
}

export async function mobile(main, vehicle, signal) {
  const region = h('div', { class: 'mobile' });
  const messages = h('div', { 'aria-live': 'polite' });
  const reload = button('读取最新任务');
  const work = h('div');
  const heading = h('h1', {}, '车辆任务');
  const connection = h('p', { class: 'minor' });
  let snapshot;
  let tag;
  let pending;
  let busy = false;

  function connectionText() {
    const offline = !navigator.onLine;
    if (snapshot) {
      return '井边记录至 ' + time(snapshot.minute) + ' · 本车预约 ' + snapshot.pending + ' 趟'
        + (snapshot.expired ? ' · 过期 ' + snapshot.expired + ' 趟' : '')
        + (offline ? ' · 网络断开，显示最近核对状态' : '');
    }
    return offline ? '网络已断开，恢复后自动核对当前状态。' : '';
  }

  function paint() {
    heading.textContent = snapshot?.vehicle ?? '车辆任务';
    const cards = [tripCard(snapshot, submitAction), gateCard(snapshot, submitAction)].filter(Boolean);
    work.replaceChildren(...cards);
    region.dataset.revision = String(snapshot?.revision ?? '');
    connection.textContent = connectionText();
  }

  async function refresh(force = false) {
    const result = await api('vehicle/' + encodeURIComponent(vehicle), {
      signal, headers: !force && tag ? { 'If-None-Match': tag } : {},
    });
    if (signal.aborted) return;
    if (result.body) {
      snapshot = result.body;
      tag = result.tag;
      paint();
    }
  }

  // 仅在首屏读取失败时启用的兜底：恢复后每 2 秒重试，成功一次即停止，不做常驻轮询。
  let watcher = null;
  function startReconnectWatch() {
    if (watcher) return;
    watcher = setInterval(async () => {
      if (signal.aborted) return clearInterval(watcher);
      if (navigator.onLine === false || document.hidden || busy || pending) return;
      try { await refresh(true); clearInterval(watcher); watcher = null; } catch { /* 下一拍再试 */ }
    }, 2000);
    signal.addEventListener('abort', () => { if (watcher) clearInterval(watcher); }, { once: true });
  }
  window.addEventListener('online', async () => {
    if (signal.aborted) return;
    connection.textContent = connectionText();
    // 有未决办理时保留同一办理号的“重试刚才办理”入口，只静默核对最新账面，不覆盖提示区。
    if (pending) {
      try { await refresh(true); } catch { /* 网络仍不稳，重试按钮保留 */ }
      return;
    }
    messages.replaceChildren(status('网络已恢复，正在核对此刻的等待或放行状态…'));
    try {
      await refresh(true);
      messages.replaceChildren(status('已恢复连接，当前状态为井边最新事实。'));
    } catch {
      messages.replaceChildren(status('网络已恢复但核对失败，将继续自动重试。', true));
      startReconnectWatch();
    }
  });
  window.addEventListener('offline', () => { connection.textContent = connectionText(); });

  function retryControl() {
    const resend = button('重试刚才办理');
    resend.addEventListener('click', retry);
    return resend;
  }

  function pendingMessage(message) {
    messages.replaceChildren(status(message, true), pending ? retryControl() : null);
    if (pending) work.querySelector('button[type=submit]')?.setAttribute('aria-disabled', 'true');
  }

  function allowNewRequest() {
    const input = work.querySelector('button[type=submit]');
    if (input) input.removeAttribute('aria-disabled');
  }

  async function transmit() {
    const current = pending;
    const reply = await send(current.body, current.operation);
    pending = undefined;
    messages.replaceChildren(status('已登记 ' + reply.body.id + ' 第 ' + reply.body.revision + ' 版。'));
    await refresh(true);
  }

  async function retry() {
    if (busy || !pending) return;
    busy = true;
    try { await transmit(); }
    catch (err) { failed(err); }
    finally { busy = false; }
  }

  function failed(err) {
    if (signal.aborted) return;
    const retryable = err instanceof TypeError && pending;
    if (!retryable) pending = undefined;
    pendingMessage(retryable ? '连接中断，可能尚未收到回执。可重试同一笔办理。' : err.message);
    if (!retryable) allowNewRequest();
  }

  async function submitAction(body) {
    if (busy || pending) return;
    pending = { body, operation: crypto.randomUUID() };
    await retry();
  }

  reload.addEventListener('click', async () => {
    if (busy) return;
    reload.disabled = true;
    try {
      await refresh();
      if (pending) {
        pendingMessage('已核对最新井边任务，仍可重试先前的办理并查询原回执。');
      } else {
        messages.replaceChildren(status('已核对井边任务。'));
      }
    } catch (err) {
      if (!signal.aborted) pendingMessage('当前无法连接井边，请恢复网络后再读取。');
    } finally { reload.disabled = false; }
  });
  main.replaceChildren(region);
  region.append(heading, connection, messages, work, h('div', { class: 'actions' }, reload, anchor('/', '井边调度')));
  try { await refresh(); }
  catch (err) {
    if (!signal.aborted) messages.replaceChildren(status(err.message, true));
    startReconnectWatch();
  }
}
