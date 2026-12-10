import { roads, sections, gates, points, fleet, station } from '../watershed/terrain.js';
import { pathBetween } from '../watershed/pathfinder.js';
import { ensure, integer, selected, Refusal } from './input.js';

// 青石坡单车道的现场放行：
// 计划窗口只用于预约排程与提示；路段是否被占，只看 passage 的现场事实
// （已进入 enteredAt 且未确认驶出 exitAt）。计划时间过了但没有驶出事实，对向仍不得放行。

export const PASSAGE_ACTIONS = ['gate.arrive', 'gate.release', 'gate.enter', 'gate.exit', 'gate.divert'];
export const ACTION_ALIASES = {
  'passage.arrive': 'gate.arrive', 'passage.release': 'gate.release',
  'passage.enter': 'gate.enter', 'passage.exit': 'gate.exit', 'passage.divert': 'gate.divert',
  'gate-arrive': 'gate.arrive', 'gate-release': 'gate.release',
  'gate-enter': 'gate.enter', 'gate-exit': 'gate.exit', 'gate-divert': 'gate.divert',
  arrive: 'gate.arrive', release: 'gate.release', enter: 'gate.enter',
  exit: 'gate.exit', divert: 'gate.divert',
};

export const passagePhases = {
  planned: '已排计划',
  waiting: '等待放行',
  permitted: '已放行',
  inside: '窄段内',
  done: '已驶出',
  bypassed: '合规绕行',
  cancelled: '已取消',
};

const phaseText = value => passagePhases[value] ?? value;

function clock(minute) {
  return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
}

function roadMinutes(id) {
  return roads.find(row => row.id === id)?.minutes ?? 0;
}

export function sectionById(id) {
  return sections.find(row => row.id === id) ?? null;
}
export function gateById(id) {
  return Object.hasOwn(gates, id) ? gates[id] : null;
}
export function sectionOfRoad(roadId) {
  return sections.find(section => section.road === roadId) ?? null;
}

export function ensureDayShape(day) {
  if (!day.passages || typeof day.passages !== 'object') day.passages = {};
  return day;
}

// 计算某一腿（out=井→地块，back=地块→井）经过受限段的计划窗口。
// slot/loadMinutes 为取水开始分钟与装水窗口长度；back 锚点沿用结算检查点口径。
export function windowForLeg(leg, legRoute, plan) {
  const section = sections.find(row => legRoute.roads.includes(row.road));
  if (!section) return null;
  const idx = legRoute.roads.indexOf(section.road);
  const beforeMinutes = legRoute.roads.slice(0, idx).reduce((sum, id) => sum + roadMinutes(id), 0);
  const entryNode = legRoute.nodes[idx];
  const exitNode = legRoute.nodes[idx + 1];
  const dir = entryNode === section.lowerGate ? 'up' : 'down';
  const anchor = leg === 'out'
    ? plan.slot + plan.loadMinutes
    : plan.slot + plan.loadMinutes + plan.outMinutes + plan.watering;
  const planStart = anchor + beforeMinutes;
  return {
    section: section.id, road: section.road, leg, dir,
    entryGate: entryNode, exitGate: exitNode,
    beforeMinutes, sectionMinutes: section.minutes,
    planStart, planEnd: planStart + section.minutes,
  };
}

export function windowsForRoute(route, slot, loadMinutes = 6) {
  const plan = { slot, loadMinutes, outMinutes: route.out.minutes, watering: route.watering ?? 16 };
  return {
    out: windowForLeg('out', route.out, plan),
    back: windowForLeg('back', route.back, plan),
  };
}

export function passageIdFor(tripId, leg) {
  return tripId + '-' + leg;
}

// 预约成立时为经过青石坡的去/回腿各建一条计划通行记录（不产生占用锁）。
export function planPassages(day, trip) {
  ensureDayShape(day);
  for (const leg of ['out', 'back']) {
    const w = windowForLeg(leg, trip.route[leg], {
      slot: trip.slot, loadMinutes: trip.loadMinutes,
      outMinutes: trip.route.out.minutes, watering: trip.route.watering ?? 16,
    });
    if (!w) continue;
    const id = passageIdFor(trip.id, leg);
    if (day.passages[id]) continue;
    day.passages[id] = {
      id, trip: trip.id, ...w, phase: 'planned',
      arriveAt: null, permitAt: null, enterAt: null, exitAt: null, divertAt: null, detour: null,
    };
  }
}

export function cancelPassages(day, tripId) {
  ensureDayShape(day);
  for (const p of Object.values(day.passages)) {
    if (p.trip === tripId && (p.phase === 'planned' || p.phase === 'waiting')) p.phase = 'cancelled';
  }
}

export function findPassage(day, tripId, leg) {
  ensureDayShape(day);
  if (leg !== 'out' && leg !== 'back') return null;
  return day.passages[passageIdFor(tripId, leg)] ?? null;
}

// 此刻持有单车道的通行：已放行待进入（承诺进入）或已进入未确认驶出（事实占用）。
// 关键：inside 的判定只看 enterAt/exitAt，与 planEnd 是否过去无关。
export function holderOf(day, excludeId = null) {
  ensureDayShape(day);
  const holders = Object.values(day.passages)
    .filter(p => p.id !== excludeId && (p.phase === 'inside' || p.phase === 'permitted'))
    .sort((a, b) => (a.enterAt ?? a.permitAt ?? 0) - (b.enterAt ?? b.permitAt ?? 0));
  return holders[0] ?? null;
}

export function insideHolder(day) {
  ensureDayShape(day);
  return Object.values(day.passages).find(p => p.phase === 'inside') ?? null;
}

export function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

// 预约排程：候选行程的计划窗口与既有未终结计划是否重叠（仅提示与建议错峰，不替代现场事实）。
export function sectionQuote(day, route, slot, loadMinutes = 6) {
  const windows = windowsForRoute(route, slot, loadMinutes);
  if (!windows.out && !windows.back) return { uses: false };
  ensureDayShape(day);
  const active = Object.values(day.passages)
    .filter(p => !['done', 'bypassed', 'cancelled'].includes(p.phase));
  const conflicts = [];
  for (const w of [windows.out, windows.back].filter(Boolean)) {
    for (const p of active) {
      if (overlaps(w.planStart, w.planEnd, p.planStart, p.planEnd)) {
        conflicts.push({ trip: p.trip, leg: p.leg, phase: p.phase,
          start: p.planStart, end: p.planEnd, atLeg: w.leg });
      }
    }
  }
  let suggestAt = slot;
  if (conflicts.length) {
    for (let s = slot + 1; s <= 1440; s += 1) {
      const trial = windowsForRoute(route, s, loadMinutes);
      const clash = [trial.out, trial.back].filter(Boolean)
        .some(w => active.some(p => overlaps(w.planStart, w.planEnd, p.planStart, p.planEnd)));
      if (!clash) { suggestAt = s; break; }
    }
  }
  const live = holderOf(day);
  return {
    uses: true, sectionId: 'QS', name: sections[0].name, road: sections[0].road,
    out: windows.out, back: windows.back, conflicts, suggestAt,
    live: live ? holderBrief(live) : null,
  };
}

function holderBrief(p) {
  return { id: p.id, trip: p.trip, leg: p.leg, dir: p.dir, entryGate: p.entryGate,
    exitGate: p.exitGate, phase: p.phase, planStart: p.planStart, planEnd: p.planEnd,
    arriveAt: p.arriveAt, permitAt: p.permitAt, enterAt: p.enterAt, exitAt: p.exitAt };
}

export function laneStatus(day) {
  const holder = holderOf(day);
  if (!holder) return { state: 'free', holder: null, expectedClearAt: null };
  const sec = sectionById(holder.section);
  const base = holder.enterAt ?? holder.permitAt ?? day.now;
  return { state: 'held', holder: holderBrief(holder),
    expectedClearAt: holder.enterAt != null ? holder.enterAt + sec.minutes : base + sec.minutes };
}

function dirLabel(p) {
  return p.dir === 'up' ? '上山（' + gates[p.entryGate].name + '→' + gates[p.exitGate].name + '）'
    : '下山（' + gates[p.entryGate].name + '→' + gates[p.exitGate].name + '）';
}

// 去掉受限道路后，为该腿求合规替代路线（宽路/缓坡绕行）。
export function alternativeLeg(trip, leg) {
  const section = sections.find(s => trip.route[leg].roads.includes(s.road));
  if (!section) return null;
  const graph = roads.filter(row => row.id !== section.road);
  const vehicle = fleet[trip.vehicle];
  const from = leg === 'out' ? station.well : trip.plot;
  const to = leg === 'out' ? trip.plot : station.well;
  const alt = pathBetween(from, to, vehicle, graph);
  if (!alt) return null;
  const directMinutes = trip.route[leg].minutes;
  return {
    leg, nodes: alt.nodes, roads: alt.roads, minutes: alt.minutes,
    directMinutes, extra: alt.minutes - directMinutes,
    names: alt.nodes.map(id => points[id].name),
  };
}

export function adviceFor(day, p) {
  const sec = sectionById(p.section) ?? sections[0];
  const detour = p.detour ?? alternativeLeg(day.trips[p.trip], p.leg);
  const detourView = detour ? {
    names: detour.names, minutes: detour.minutes, extra: detour.extra,
    nodes: detour.nodes, roads: detour.roads,
  } : null;
  const detourLine = detourView
    ? '合规绕行路线：' + detourView.names.join(' → ') + '，约 ' + detourView.minutes
      + ' 分钟，比原路线多 ' + detourView.extra + ' 分钟。'
    : '本车没有可通行的合规绕行路线，应在卡口等待。';

  if (p.phase === 'done') {
    return { choice: 'done', title: '已确认驶出',
      text: '本趟已于 ' + clock(p.exitAt) + ' 确认驶出' + sec.name + '，受限路段已让出，对端可按事实办理。', detour: null };
  }
  if (p.phase === 'bypassed') {
    return { choice: 'bypassed', title: '已改走合规道路',
      text: '本趟已选择合规绕行，未占用青石坡单车道。' + (p.detour ? '绕行 ' + p.detour.names.join(' → ') + '（多 ' + p.detour.extra + ' 分钟）。' : ''),
      detour: detourView };
  }
  if (p.phase === 'cancelled') {
    return { choice: 'cancelled', title: '计划已取消', text: '该趟预约已撤回，通行计划一并取消。', detour: null };
  }
  if (p.phase === 'inside') {
    return { choice: 'inside', title: '窄段内行驶中',
      text: '本车已于 ' + clock(p.enterAt) + ' 进入' + sec.name + '（' + dirLabel(p) + '），在另一端确认驶出前，对向不会被放行。', detour: detourView };
  }
  if (p.phase === 'permitted') {
    return { choice: 'go', title: '已放行，可以进入',
      text: '卡口值勤已于 ' + clock(p.permitAt) + ' 放行，请即进入' + sec.name + '；进入后由入口登记、出口确认驶出。', detour: detourView };
  }

  const holder = holderOf(day, p.id);
  if (p.phase === 'waiting') {
    if (holder) {
      const etaClear = holder.enterAt != null ? holder.enterAt + sec.minutes
        : (holder.permitAt ?? day.now) + sec.minutes;
      const waitMinutes = Math.max(0, etaClear - day.now);
      const overdue = holder.phase === 'inside' && day.now > holder.planEnd;
      const reason = '青石坡当前被 ' + holder.trip + '（' + dirLabel(holder) + '，'
        + (holder.enterAt != null ? clock(holder.enterAt) + ' 进入' : '已放行待进入')
        + '）占用，尚未确认驶出。'
        + (overdue
          ? ' 其计划占用应于 ' + clock(holder.planEnd) + ' 结束，但现场没有驶出确认，计划结束不等于空路。'
          : ' 按段内约 ' + sec.minutes + ' 分钟车程，预计 ' + clock(etaClear) + ' 后清空。');
      const recommend = detourView && waitMinutes > detourView.extra ? 'detour' : 'wait';
      const action = recommend === 'detour'
        ? '建议改走合规道路，绕行增加的时间短于预计等待。'
        : '建议在原卡口原地等待，值勤确认占用车驶出后即放行。';
      return { choice: recommend, title: '等待放行', reason, waitMinutes, etaClearAt: etaClear,
        text: reason + ' ' + action + ' ' + detourLine, detour: detourView };
    }
    return { choice: 'ready', title: '等待卡口放行', waitMinutes: p.arriveAt != null ? Math.max(0, day.now - p.arriveAt) : 0,
      text: '本车已于 ' + clock(p.arriveAt) + ' 到达 ' + gates[p.entryGate].name + ' 报到；青石坡当前没有未确认驶出的车辆，等待值勤放行。 ' + detourLine,
      detour: detourView };
  }

  // planned
  const planText = '预约已排青石坡计划窗口：' + clock(p.planStart) + '–' + clock(p.planEnd)
    + '（' + dirLabel(p) + '）。计划只作排程，实际能否通行以到达报到和现场放行/驶出事实为准。';
  if (holder) {
    return { choice: 'planned-blocked', title: '计划已排，路段现被占用',
      text: planText + ' 当前占用车 ' + holder.trip + ' 尚未确认驶出。', detour: detourView };
  }
  return { choice: 'planned', title: '计划窗口已预留', text: planText, detour: detourView };
}

export function passageView(day, p) {
  const sec = sectionById(p.section) ?? sections[0];
  const trip = day.trips[p.trip];
  const advice = adviceFor(day, p);
  const legReady = trip && ((p.leg === 'out' && trip.status === 'loaded')
    || (p.leg === 'back' && trip.status === 'delivered'));
  return {
    id: p.id, trip: p.trip, leg: p.leg, section: p.section, sectionName: sec.name, road: sec.road,
    dir: p.dir, dirLabel: dirLabel(p),
    plotName: trip ? points[trip.plot].name : null,
    vehicleId: trip?.vehicle ?? null, vehicleName: trip ? fleet[trip.vehicle].name : null,
    liters: trip?.liters ?? null, cargo: trip?.cargo ?? null,
    entryGate: p.entryGate, entryGateName: gates[p.entryGate]?.name ?? p.entryGate,
    exitGate: p.exitGate, exitGateName: gates[p.exitGate]?.name ?? p.exitGate,
    phase: p.phase, phaseName: phaseText(p.phase),
    planStart: p.planStart, planEnd: p.planEnd,
    arriveAt: p.arriveAt, permitAt: p.permitAt, enterAt: p.enterAt, exitAt: p.exitAt, divertAt: p.divertAt,
    waitMinutes: p.arriveAt != null
      ? Math.max(0, (p.permitAt ?? p.enterAt ?? day.now) - p.arriveAt) : null,
    canArrive: p.phase === 'planned' && Boolean(legReady),
    canRelease: p.phase === 'waiting',
    canEnter: p.phase === 'permitted',
    canExit: p.phase === 'inside',
    canDivert: p.phase === 'waiting' || p.phase === 'permitted',
    advice,
  };
}

// 司机手机只需要本车当前这一腿的通行状态，不依赖整张图。
export function vehicleGateStatus(day, trip) {
  if (!trip) return null;
  let leg = null;
  if (trip.status === 'loaded') leg = 'out';
  else if (trip.status === 'delivered') leg = 'back';
  else if (trip.status === 'reserved') leg = 'out';
  if (!leg) return null;
  const p = findPassage(day, trip.id, leg);
  if (!p) return { usesSection: false };
  return { usesSection: true, ...passageView(day, p) };
}

export function tripGateBadge(day, trip) {
  ensureDayShape(day);
  const ps = Object.values(day.passages).filter(p => p.trip === trip.id);
  if (!ps.length) return null;
  const order = { inside: 0, permitted: 1, waiting: 2, planned: 3, bypassed: 4, done: 5, cancelled: 6 };
  const p = ps.toSorted((a, b) => (order[a.phase] ?? 9) - (order[b.phase] ?? 9))[0];
  return { phase: p.phase, phaseName: phaseText(p.phase), leg: p.leg, dirLabel: dirLabel(p) };
}

function sortedViews(day, list) {
  return list.map(p => passageView(day, p))
    .sort((a, b) => (a.arriveAt ?? a.planStart) - (b.arriveAt ?? b.planStart) || a.id.localeCompare(b.id));
}

export function gateSnapshot(day, gateId) {
  const gate = selected(gates, gateId, '值勤卡口');
  const sec = sectionById(gate.section);
  ensureDayShape(day);
  const all = Object.values(day.passages).filter(p => p.section === sec.id);
  const atEntry = all.filter(p => p.entryGate === gate.id);
  const atExit = all.filter(p => p.exitGate === gate.id);
  const recent = all.filter(p => ['done', 'bypassed', 'cancelled'].includes(p.phase))
    .toSorted((a, b) => (b.exitAt ?? b.divertAt ?? b.planEnd) - (a.exitAt ?? a.divertAt ?? a.planEnd))
    .slice(0, 8).map(p => passageView(day, p));
  return {
    revision: day.revision, minute: day.now,
    gate: { id: gate.id, name: gate.name, post: gate.post, at: gate.at, side: gate.side, duty: gate.duty },
    section: { id: sec.id, name: sec.name, road: sec.road, minutes: sec.minutes, description: sec.description },
    lane: laneStatus(day),
    groups: {
      arrivals: sortedViews(day, atEntry.filter(p => p.phase === 'planned' && passageView(day, p).canArrive)),
      waiting: sortedViews(day, atEntry.filter(p => p.phase === 'waiting')),
      permitted: sortedViews(day, atEntry.filter(p => p.phase === 'permitted')),
      emerging: sortedViews(day, atExit.filter(p => p.phase === 'inside')),
    },
    recent,
  };
}

export function sectionSnapshot(day) {
  ensureDayShape(day);
  const sec = sections[0];
  const all = Object.values(day.passages).filter(p => p.section === sec.id);
  return {
    revision: day.revision, minute: day.now,
    section: { id: sec.id, name: sec.name, road: sec.road, minutes: sec.minutes, description: sec.description },
    gates: Object.values(gates).map(g => ({ id: g.id, name: g.name, post: g.post, side: g.side })),
    lane: laneStatus(day),
    passages: all.toSorted((a, b) => a.planStart - b.planStart || a.id.localeCompare(b.id))
      .map(p => passageView(day, p)),
  };
}

function atTime(day, raw) {
  return integer(raw.at, '现场分钟', day.now, 1440);
}

function requirePassage(day, trip, leg) {
  const p = findPassage(day, trip.id, leg);
  ensure(p, 'passage', '该趟没有青石坡通行计划', 404);
  return p;
}

function requirePhase(p, ...phases) {
  ensure(phases.includes(p.phase), 'phase', '卡口通行状态已变化，请读取最新状态后再办理', 409,
    { current: p.phase, phases });
}

export function arrivePassage(day, raw, trip) {
  const p = requirePassage(day, trip, raw.leg);
  const at = atTime(day, raw);
  const needed = p.leg === 'out' ? 'loaded' : 'delivered';
  ensure(trip.status === needed, 'phase',
    p.leg === 'out' ? '井口取水成立后才能登记上山到达卡口' : '地块实送成立后才能登记下山到达卡口', 409,
    { current: trip.status, needed });
  requirePhase(p, 'planned');
  p.phase = 'waiting';
  p.arriveAt = at;
  return { trip, amount: null };
}

export function releasePassage(day, raw, trip) {
  const p = requirePassage(day, trip, raw.leg);
  const at = atTime(day, raw);
  requirePhase(p, 'waiting');
  const holder = holderOf(day, p.id);
  if (holder) {
    throw new Refusal('lane-busy',
      '青石坡窄段仍有 ' + holder.trip + '（' + dirLabel(holder) + '）未确认驶出，不能放行眼前车辆', 409,
      { holder: holderBrief(holder), rule: 'fact-occupancy' });
  }
  p.phase = 'permitted';
  p.permitAt = at;
  return { trip, amount: null };
}

export function enterPassage(day, raw, trip) {
  const p = requirePassage(day, trip, raw.leg);
  const at = atTime(day, raw);
  requirePhase(p, 'permitted');
  p.phase = 'inside';
  p.enterAt = at;
  return { trip, amount: null };
}

export function exitPassage(day, raw, trip) {
  const p = requirePassage(day, trip, raw.leg);
  const at = atTime(day, raw);
  requirePhase(p, 'inside');
  p.phase = 'done';
  p.exitAt = at;
  return { trip, amount: null };
}

export function divertPassage(day, raw, trip) {
  const p = requirePassage(day, trip, raw.leg);
  const at = atTime(day, raw);
  requirePhase(p, 'waiting', 'permitted');
  const alt = alternativeLeg(trip, p.leg);
  ensure(alt, 'detour', '该车型没有避开青石坡窄段的合规道路，只能原地等待', 409);
  p.detour = alt;
  p.phase = 'bypassed';
  p.divertAt = at;
  return { trip, amount: null };
}

export const gateHandlers = {
  'gate.arrive': arrivePassage,
  'gate.release': releasePassage,
  'gate.enter': enterPassage,
  'gate.exit': exitPassage,
  'gate.divert': divertPassage,
};
