import { anchor, box, h, status, table, text, time } from './dom.js';
import { load } from './transport.js';

const asTime = value => value === null ? '—' : time(value);
const liters = value => value === null ? '—' : value + ' 升';
function deviation(value) {
  if (value === null) return '—';
  if (value === 0) return '如期';
  return (value < 0 ? '提早 ' : '推迟 ') + Math.abs(value) + ' 分钟';
}
function checkpointTable(data) {
  return table('预约与实际办理', ['动作', '承诺时间', '实际时间', '差值', '办理量', '说明'],
    data.checkpoints.map(step => [
      step.label, asTime(step.target), asTime(step.actual), deviation(step.delay),
      liters(step.amount), step.note ?? '—',
    ]));
}
function waterRows(data) {
  const labels = [
    ['requested','预约水量'], ['loaded','实取'], ['received','实送'], ['returned','回井'],
    ['lost','损耗'], ['onTruck','尚在车载'], ['deficit','未达到预约'],
  ];
  return h('dl', { class: 'totals' }, labels.map(([id,name]) =>
    h('div', {}, h('dt', {}, name), h('dd', {}, liters(data.amounts[id])))));
}

function passageTable(data) {
  const list = data.passages ?? [];
  if (!list.length) return null;
  return table('青石坡取水后等候与通过记录',
    ['通行腿', '方向', '状态', '计划窗口', '报到', '放行', '进入', '确认驶出', '等候分钟'],
    list.map(p => [
      p.leg === 'out' ? '上山去程' : '下山返程', p.dirLabel, p.phaseName,
      asTime(p.planStart) + '–' + asTime(p.planEnd),
      asTime(p.arriveAt), asTime(p.permitAt), asTime(p.enterAt), asTime(p.exitAt),
      p.waitMinutes === null ? '—' : p.waitMinutes,
    ]));
}

export async function show(main, signal) {
  const id = new URLSearchParams(location.search).get('trip') ?? '';
  const data = await load('settlement?trip=' + encodeURIComponent(id), signal);
  if (signal.aborted) return;
  const params = new URLSearchParams({ trip: data.id, version: data.revision });
  const findings = data.findings.map(row => status(row.text, row.kind !== 'released'));
  main.replaceChildren(h('h1', {}, '趟次结算 ' + data.id),
    box(h('p', {}, data.plot + ' · ' + data.vehicle + ' · ' + data.actualPhase),
      text(data.route.join(' → ')), waterRows(data), findings),
    box(passageTable(data) ?? text('该趟路线不经过青石坡单车道。'),
      h('p', { class: 'minor' }, '同一趟的取水、卡口等候、进入、驶出与到达均可按版本查证；计划时间不替代现场驶出事实。')),
    box(checkpointTable(data), data.cancelled ? text('撤回于 ' + time(data.cancelled.at)
      + ' · ' + data.cancelled.note) : null),
    h('div', { class: 'actions' }, anchor('/history?' + params, '查看同版本原据'),
      anchor('/api/water.csv?' + params, '下载同版本 CSV'), anchor('/gate/G0', '井口岔道卡口'),
      anchor('/gate/G1', '青石坡卡口'), anchor('/', '返回井边调度')));
}
