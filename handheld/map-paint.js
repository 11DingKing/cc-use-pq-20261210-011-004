const colors = {
  hill: '#f3efe1', line: '#c6c8ad', dry: '#9c5730', well: '#166377', route: '#356351',
  returnRoute: '#30677b', label: '#263a26', white: '#ffffff',
  sectionFree: '#2f7d52', sectionHeld: '#b3402a', gate: '#7a3b12',
};

function project(width, height, point) {
  return [42 + point.x * (width - 100) / 100, 35 + point.y * (height - 82) / 100];
}
function segment(ctx, a, b) {
  ctx.beginPath();
  ctx.moveTo(a[0], a[1]);
  ctx.lineTo(b[0], b[1]);
  ctx.stroke();
}
function paths(ctx, nodes, point, color, dashed) {
  ctx.strokeStyle = color;
  ctx.lineWidth = dashed ? 2 : 4;
  ctx.setLineDash(dashed ? [6, 5] : []);
  for (let i = 1; i < nodes.length; i++) segment(ctx, point(nodes[i - 1]), point(nodes[i]));
  ctx.setLineDash([]);
}
function contours(ctx, width, height) {
  ctx.strokeStyle = colors.line;
  ctx.lineWidth = 1;
  for (let i = 0; i < 9; i++) {
    const y = 32 + i * (height - 62) / 9;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(width * .3, y + 55, width * .62, y - 48, width, y - 11);
    ctx.stroke();
  }
}
export function renderMap(canvas, data, showBack) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  const positions = new Map(data.locations.map(entry => [entry.id, project(width, height, entry)]));
  const point = id => positions.get(id);
  ctx.fillStyle = colors.hill;
  ctx.fillRect(0, 0, width, height);
  contours(ctx, width, height);
  for (const road of data.roads) {
    ctx.strokeStyle = colors.dry;
    ctx.lineWidth = road.width;
    segment(ctx, point(road.from), point(road.to));
  }
  if (data.trip) {
    paths(ctx, data.trip.out.nodes, point, colors.route, false);
    if (showBack) paths(ctx, data.trip.back.nodes, point, colors.returnRoute, true);
  }
  paintSection(ctx, data, point);
  ctx.font = '15px sans-serif';
  ctx.textBaseline = 'middle';
  for (const row of data.locations) {
    const [x,y] = point(row.id);
    ctx.fillStyle = row.id === 'W0' ? colors.well : colors.white;
    ctx.strokeStyle = colors.route;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = colors.label;
    ctx.fillText(row.name, x + 9, y + (row.id === 'N3' ? 13 : 0));
  }
}

function paintSection(ctx, data, point) {
  const section = data.section;
  if (!section) return;
  const road = data.roads.find(row => row.id === section.road);
  if (!road) return;
  const a = point(road.from);
  const b = point(road.to);
  const held = data.lane?.state === 'held';
  const color = held ? colors.sectionHeld : colors.sectionFree;
  ctx.save();
  ctx.globalAlpha = 0.28;
  ctx.strokeStyle = color;
  ctx.lineWidth = 12;
  segment(ctx, a, b);
  ctx.globalAlpha = 0.95;
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.setLineDash([7, 5]);
  segment(ctx, a, b);
  ctx.setLineDash([]);
  // 两端值勤卡口方块
  for (const [x, y] of [a, b]) {
    ctx.fillStyle = colors.gate;
    ctx.fillRect(x - 5, y - 5, 10, 10);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x - 5, y - 5, 10, 10);
  }
  // 占用方向箭头与标签
  const holder = data.lane?.holder;
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  if (holder) {
    const from = point(holder.entryGate);
    const to = point(holder.exitGate);
    const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(mx + Math.cos(angle) * 9, my + Math.sin(angle) * 9);
    ctx.lineTo(mx + Math.cos(angle + 2.5) * 9, my + Math.sin(angle + 2.5) * 9);
    ctx.lineTo(mx + Math.cos(angle - 2.5) * 9, my + Math.sin(angle - 2.5) * 9);
    ctx.closePath();
    ctx.fill();
  }
  ctx.font = 'bold 14px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  const label = '青石坡单车道' + (held ? '·占用' : '·空闲');
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(255,252,244,.92)';
  ctx.strokeText(label, mx, my - 14);
  ctx.fillStyle = color;
  ctx.fillText(label, mx, my - 14);
  ctx.textAlign = 'start';
  ctx.restore();
}
