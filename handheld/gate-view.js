import { anchor, box, button, field, h, status, table, time } from './dom.js';
import { api, send } from './transport.js';

function dash(value) {
  return value === null || value === undefined ? '—' : time(value);
}

function badge(label, phase) {
  const tone = ['inside', 'waiting', 'planned-blocked'].includes(phase) ? 'gate-badge warn'
    : ['done', 'bypassed'].includes(phase) ? 'gate-badge ok' : 'gate-badge';
  return h('span', { class: tone, 'data-phase': phase }, label);
}

function holderText(lane) {
  const holder = lane.holder;
  if (!holder) return '';
  const when = holder.enterAt != null ? '已于 ' + time(holder.enterAt) + ' 进入窄段'
    : '已于 ' + time(holder.permitAt) + ' 放行待进入';
  const overdue = holder.phase === 'inside' && lane.minute > holder.planEnd;
  return holder.trip + '（' + (holder.dir === 'up' ? '上山' : '下山') + '）' + when
    + '，尚未确认驶出' + (overdue ? '；计划 ' + time(holder.planEnd) + ' 结束但无驶出事实，仍按占用处理' : '');
}

function card(p, ctx) {
  const form = h('form', { class: 'gate-card box', 'data-passage': p.id, 'data-phase': p.phase });
  const head = h('div', { class: 'gate-card-head' },
    h('h3', {}, p.trip + ' · ' + p.sectionName),
    badge(p.phaseName, p.phase));
  const meta = h('dl', { class: 'inline' }, [
    ['方向', p.dirLabel],
    ['车辆 / 地块', p.vehicleName + ' · ' + p.plotName],
    ['计划窗口', time(p.planStart) + '–' + time(p.planEnd)],
    ['报到', dash(p.arriveAt)], ['放行', dash(p.permitAt)],
    ['进入', dash(p.enterAt)], ['驶出', dash(p.exitAt)],
  ].map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value))));
  const reason = h('p', { class: p.phase === 'waiting' || p.phase === 'inside' ? 'gate-reason' : 'minor',
    role: 'status' }, p.advice.text);
  const at = h('input', { name: 'at', type: 'number', step: 1, min: 0, max: 1440, value: ctx.minute, required: true });
  const note = h('input', { name: 'note', maxlength: 100, required: true, value: '卡口现场核对登记' });
  const buttons = [];
  const add = (action, label, kind) => {
    const btn = h('button', { type: 'submit', class: kind ? 'gate-btn ' + kind : 'gate-btn',
      'data-action': action }, label);
    buttons.push(btn);
  };
  if (p.canArrive) add('gate.arrive', '登记到达');
  if (p.canRelease) add('gate.release', '放行', 'primary');
  if (p.canEnter) add('gate.enter', '确认进入窄段', 'primary');
  if (p.canExit) add('gate.exit', '确认驶出', 'primary');
  if (p.canDivert) add('gate.divert', '改走合规道路', 'ghost');
  form.append(head, meta, reason,
    h('div', { class: 'field-grid' }, field('现场分钟', at), field('卡口说明', note)),
    h('div', { class: 'actions gate-actions' }, ...buttons));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const clicked = event.submitter?.dataset.action;
    const action = clicked ?? form.querySelector('button[data-action]')?.dataset.action;
    if (!action || ctx.busy || ctx.pending) return;
    const data = new FormData(form);
    ctx.submit(p, action, { at: Number(data.get('at')), note: String(data.get('note') ?? '').trim() });
  });
  return form;
}

function passageTable(list) {
  if (!list.length) return h('p', { class: 'minor' }, '暂无记录。');
  return table('青石坡通行记录', ['趟次', '方向', '状态', '计划', '报到', '放行', '进入', '驶出'],
    list.map(p => [p.trip, p.dir === 'up' ? '上山' : '下山', p.phaseName,
      time(p.planStart) + '–' + time(p.planEnd), dash(p.arriveAt), dash(p.permitAt),
      dash(p.enterAt), dash(p.exitAt)]));
}

export async function show(main, signal, gateId) {
  const region = h('div', { class: 'gate-board' });
  const messages = h('div', { 'aria-live': 'polite' });
  const refreshBtn = button('刷新卡口状态');
  const work = h('div');
  let board = null;
  let tag = null;
  let pending = null;
  let busy = false;
  const ctx = {
    get minute() { return board?.minute ?? 0; },
    get busy() { return busy; },
    get pending() { return pending; },
    async submit(p, action, fields) {
      if (busy || pending) return;
      const body = { action, revision: board.revision, id: p.trip, leg: p.leg, ...fields };
      pending = { body, operation: crypto.randomUUID() };
      busy = true;
      messages.replaceChildren(status('正在登记 ' + p.trip + ' …'));
      try {
        const reply = await send(body, pending.operation);
        pending = null;
        messages.replaceChildren(status('已登记 ' + reply.body.id + ' · ' + action.replace('gate.', '') + '（第 ' + reply.body.revision + ' 版）。'));
        await load(true);
      } catch (err) {
        if (signal.aborted) return;
        if (err instanceof TypeError && pending) {
          const resend = button('重试刚才的卡口办理');
          resend.addEventListener('click', () => retry());
          messages.replaceChildren(status('连接中断，可能尚未收到回执，可重试同一笔办理。', true), resend);
        } else {
          pending = null;
          messages.replaceChildren(status(err.message || '卡口办理被拒绝，请读取最新状态。', true));
          await load(true).catch(() => {});
        }
      } finally { busy = false; }
    },
  };
  async function retry() {
    if (busy || !pending) return;
    busy = true;
    const current = pending;
    try {
      const reply = await send(current.body, current.operation);
      pending = null;
      messages.replaceChildren(status('已补登记 ' + reply.body.id + '（第 ' + reply.body.revision + ' 版）。'));
      await load(true);
    } catch (err) {
      if (!signal.aborted && !(err instanceof TypeError)) {
        pending = null;
        messages.replaceChildren(status(err.message, true));
        await load(true).catch(() => {});
      } else if (!signal.aborted) {
        const resend = button('重试刚才的卡口办理');
        resend.addEventListener('click', () => retry());
        messages.replaceChildren(status('仍无法连接，恢复网络后可重试同一笔办理。', true), resend);
      }
    } finally { busy = false; }
  }

  function paint() {
    if (!board) return;
    region.dataset.revision = String(board.revision);
    region.dataset.gate = gateId ?? 'QS';
    const isSection = !gateId;
    const title = isSection ? '青石坡 · 全段值勤' : board.gate.name + ' · ' + board.gate.post;
    const lane = board.lane;
    const banner = lane.state === 'held'
      ? h('div', { class: 'lane-banner held', role: 'alert' },
          h('strong', {}, '窄段占用中'), h('p', {}, holderText({ ...lane, minute: board.minute })))
      : h('div', { class: 'lane-banner free', role: 'status' },
          h('strong', {}, '青石坡窄段当前空闲'),
          h('p', {}, '同一时刻只放行一辆车；放行与清空以现场进入、驶出事实为准，不以计划时间为准。'));
    const head = h('div', {}, h('h1', {}, title),
      h('p', { class: 'minor' }, board.section.name + '（道路 ' + board.section.road + ' · ' + board.section.minutes
        + ' 分钟 · 单车道） · 记录至 ' + time(board.minute)));
    const links = h('div', { class: 'actions' }, refreshBtn,
      anchor('/gate/G0', '井口岔道卡口 G0'), anchor('/gate/G1', '青石坡卡口 G1'),
      anchor('/qingshipo', '全段看板'), anchor('/', '返回井边调度'), anchor('/map', '路况全图'));

    let bodyNodes;
    if (isSection) {
      const active = board.passages.filter(p => ['planned', 'waiting', 'permitted', 'inside'].includes(p.phase));
      bodyNodes = [
        box(h('h2', {}, '在途与待办通行'), active.length
          ? h('div', { class: 'gate-list' }, ...active.map(p => card(p, ctx)))
          : h('p', { class: 'minor' }, '当前没有需要办理的通行。')),
        box(h('h2', {}, '今日通行原据'), passageTable(board.passages)),
      ];
    } else {
      const g = board.groups;
      bodyNodes = [
        box(h('h2', {}, '本口登记到达'), h('div', { class: 'gate-list' },
          ...g.arrivals.map(p => card(p, ctx)), g.arrivals.length ? null : h('p', { class: 'minor' }, '没有待登记到达的车辆。'))),
        box(h('h2', {}, '本口待放行'), h('div', { class: 'gate-list' },
          ...g.waiting.map(p => card(p, ctx)), g.waiting.length ? null : h('p', { class: 'minor' }, '没有在本口等待放行的车辆。'))),
        box(h('h2', {}, '已放行 · 待确认进入'), h('div', { class: 'gate-list' },
          ...g.permitted.map(p => card(p, ctx)), g.permitted.length ? null : h('p', { class: 'minor' }, '暂无。'))),
        box(h('h2', {}, '对端驶来 · 确认驶出'), h('div', { class: 'gate-list' },
          ...g.emerging.map(p => card(p, ctx)), g.emerging.length ? null : h('p', { class: 'minor' }, '暂无段内车辆到达本口。'))),
        box(h('h2', {}, '最近通行'), passageTable(board.recent)),
      ];
    }
    work.replaceChildren(...bodyNodes);
    region.replaceChildren(head, banner, messages, links, work);
  }

  async function load(force = false) {
    const path = gateId ? 'gate?gate=' + encodeURIComponent(gateId) : 'section';
    const result = await api(path, { signal, headers: !force && tag ? { 'If-None-Match': tag } : {} });
    if (signal.aborted) return;
    if (result.body) { board = result.body; tag = result.tag; paint(); }
  }

  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    try { await load(true); messages.replaceChildren(status('已核对最新卡口事实。')); }
    catch (err) { if (!signal.aborted) messages.replaceChildren(status('当前无法连接调度台，请恢复网络后刷新。', true)); }
    finally { refreshBtn.disabled = false; }
  });
  // 值勤看板定时核对；正在填写或有未决办理时不重绘，避免打断录入。
  const timer = setInterval(() => {
    if (signal.aborted || document.hidden || pending || busy) return;
    if (region.querySelector('form:focus-within')) return;
    load().catch(() => {});
  }, 8000);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });

  main.replaceChildren(region);
  try { await load(); }
  catch (err) {
    if (!signal.aborted) main.replaceChildren(h('div', { class: 'gate-board' },
      h('h1', {}, gateId ? '青石坡值勤' : '青石坡全段'), status(err.message || '暂时无法读取卡口状态', true),
      h('div', { class: 'actions' }, button('重试', 'button')), anchor('/', '返回井边调度')));
    const retryBtn = main.querySelector('button');
    retryBtn?.addEventListener('click', () => location.reload());
  }
}
