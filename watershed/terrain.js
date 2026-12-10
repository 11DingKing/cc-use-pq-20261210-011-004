export const station = { title: '北梁养护站', well: 'W0', water: 1320, close: 630 };

export const locations = [
  { id: 'W0', name: '院井', x: 9, y: 72 },
  { id: 'G0', name: '井口岔道', x: 23, y: 70 },
  { id: 'G1', name: '青石坡', x: 38, y: 48 },
  { id: 'G2', name: '缓坡转台', x: 48, y: 81 },
  { id: 'G3', name: '瞭望亭', x: 61, y: 29 },
  { id: 'N1', name: '北梁幼苗区', x: 82, y: 17 },
  { id: 'N2', name: '西坡补栽区', x: 79, y: 47 },
  { id: 'N3', name: '石湾保苗区', x: 79, y: 75 },
  { id: 'N4', name: '鞍口成林带', x: 60, y: 56 },
  { id: 'N5', name: '南沟幼苗区', x: 23, y: 19 },
];

export const roads = [
  { id: 'a', from: 'W0', to: 'G0', minutes: 4, width: 2, grade: 5 },
  { id: 'b', from: 'G0', to: 'G1', minutes: 9, width: 1, grade: 14 },
  { id: 'c', from: 'G0', to: 'G2', minutes: 12, width: 2, grade: 8 },
  { id: 'd', from: 'G1', to: 'G3', minutes: 8, width: 1, grade: 15 },
  { id: 'e', from: 'G2', to: 'G3', minutes: 15, width: 2, grade: 10 },
  { id: 'f', from: 'G3', to: 'N1', minutes: 8, width: 2, grade: 9 },
  { id: 'g', from: 'G3', to: 'N2', minutes: 11, width: 2, grade: 7 },
  { id: 'h', from: 'G2', to: 'N3', minutes: 10, width: 2, grade: 8 },
  { id: 'i', from: 'G2', to: 'N4', minutes: 8, width: 2, grade: 6 },
  { id: 'j', from: 'G1', to: 'N5', minutes: 10, width: 1, grade: 16 },
  { id: 'k', from: 'G1', to: 'N4', minutes: 5, width: 1, grade: 11 },
];

export const plots = [
  { id: 'N1', phase: '幼苗期', target: 460, minimum: 140, dryness: 91, before: 330 },
  { id: 'N2', phase: '初补栽', target: 390, minimum: 100, dryness: 77, before: 425 },
  { id: 'N3', phase: '保苗期', target: 310, minimum: 80, dryness: 68, before: 530 },
  { id: 'N4', phase: '成林期', target: 260, minimum: 90, dryness: 49, before: 600 },
  { id: 'N5', phase: '幼苗期', target: 210, minimum: 65, dryness: 89, before: 380 },
];

export const vehicles = [
  { id: 'V1', name: '窄道轻车', tank: 230, width: 1, grade: 16 },
  { id: 'V2', name: '补水大车', tank: 420, width: 2, grade: 10 },
  { id: 'V3', name: '机动三轮', tank: 170, width: 1, grade: 14 },
];

// 青石坡窄段：道路 b（井口岔道 G0 — 青石坡 G1）宽仅 1 米，同一时刻只允许一辆车通过。
// 满载车上山走 G0→G1（上行），返车下山走 G1→G0（下行），两端各设一个值勤卡口。
export const sections = [
  {
    id: 'QS', name: '青石坡窄段', road: 'b',
    lowerGate: 'G0', upperGate: 'G1',
    minutes: 9, width: 1, grade: 14,
    rule: 'single',
    description: '宽 1 米、坡度 14% 的单行窄段，同一段时间只放行一辆车；占用以现场进入/驶出事实为准。',
  },
];

export const gates = {
  G0: { id: 'G0', name: '井口岔道卡口', post: '井边端（窄段下口）', at: 'G0', side: 'lower', section: 'QS',
    duty: '判断上山满载车能否进入青石坡；并确认下山车在本口驶出。' },
  G1: { id: 'G1', name: '青石坡卡口', post: '坡顶端（窄段上口）', at: 'G1', side: 'upper', section: 'QS',
    duty: '判断下山返车能否进入青石坡；并确认上山水车在本口驶出。' },
};

export const points = Object.fromEntries(locations.map(row => [row.id, row]));
export const fleet = Object.fromEntries(vehicles.map(row => [row.id, row]));
export const areas = Object.fromEntries(plots.map(row => [row.id, row]));
