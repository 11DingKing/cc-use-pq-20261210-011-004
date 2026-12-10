import { anchor, box, button, field, h, select, status, table, text, time } from './dom.js';
import { load } from './transport.js';

function routeDetails(data) {
  if (!data.trip) return text('可从井边任务中选择一趟查看推荐去回路线。');
  const names = new Map(data.locations.map(entry => [entry.id, entry.name]));
  return table('推荐路线', ['方向', '节点', '行车时间'], [
    ['上山', data.trip.out.nodes.map(id => names.get(id)).join(' → '), data.trip.out.minutes + ' 分钟'],
    ['回井', data.trip.back.nodes.map(id => names.get(id)).join(' → '), data.trip.back.minutes + ' 分钟'],
  ]);
}

function sectionPanel(data) {
  if (!data.section) return null;
  const held = data.lane?.state === 'held';
  const holder = data.lane?.holder;
  const line = held
    ? status('青石坡单车道当前占用：' + holder.trip + '（' + (holder.dir === 'up' ? '上山' : '下山') + '）'
      + (holder.enterAt != null ? '，' + time(holder.enterAt) + ' 进入' : '')
      + '，尚未确认驶出；计划结束不代表空路。', true)
    : status('青石坡单车道当前空闲，两端卡口可按现场事实放行。');
  return box(h('h2', {}, '青石坡受限路段'), line,
    text('道路 ' + data.section.road + '：' + data.section.minutes + ' 分钟、宽 1 米；G0 井口岔道与 G1 青石坡各设值勤卡口。'),
    h('div', { class: 'actions' }, anchor('/gate/G0', 'G0 卡口看板'), anchor('/gate/G1', 'G1 卡口看板'),
      anchor('/qingshipo', '全段看板')));
}

export async function show(main, signal) {
  const id = new URLSearchParams(location.search).get('trip');
  const data = await load('map' + (id ? '?trip=' + encodeURIComponent(id) : ''), signal);
  if (signal.aborted) return;
  const panel = h('div');
  const display = button('展开山路图');
  const canvas = h('canvas', { width: 1000, height: 510, role: 'img', 'aria-label': '补水路线示意图' });
  const legend = select('route', [['out', '上山'], ['all', '上山和回井']], 'out');
  display.addEventListener('click', async () => {
    display.disabled = true;
    try {
      const { renderMap } = await import('./map-paint.js');
      if (signal.aborted) return;
      const draw = () => renderMap(canvas, data, legend.value === 'all');
      draw();
      legend.addEventListener('change', draw);
      panel.replaceChildren(data.trip ? field('图示方向', legend) : null, canvas);
      display.hidden = true;
    } catch (error) {
      if (!signal.aborted) panel.replaceChildren(status(error.message, true));
    } finally { display.disabled = false; }
  });
  const names = new Map(data.locations.map(entry => [entry.id, entry.name]));
  main.replaceChildren(h('h1', {}, '山路和地块'), sectionPanel(data),
    box(routeDetails(data), display, panel),
    box(table('路段条件', ['起点', '终点', '分钟', '宽级', '坡度'], data.roads.map(road => [
      names.get(road.from), names.get(road.to), road.minutes, road.width, road.grade + '%',
      road.id === data.section?.road ? '单车道受限' : '',
    ]))), anchor('/', '返回井边调度'));
}
