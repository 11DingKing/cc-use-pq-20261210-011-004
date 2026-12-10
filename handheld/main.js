import { anchor, h, status } from './dom.js';
import { mobile } from './mobile-shift.js';

const routes = {
  '/': () => import('./well-desk.js'),
  '/map': () => import('./slope-map.js'),
  '/settlement': () => import('./settlement-view.js'),
  '/history': () => import('./history-view.js'),
};
const path = location.pathname;
const sub = /^\/mobile\/([A-Z][0-9])$/.exec(path);
const gate = /^\/(?:gate|duty|checkpoint)\/([A-Z][0-9])$/.exec(path);
const sectionBoard = path === '/qingshipo' || /^\/(?:gate|duty|checkpoint)$/.test(path);
const main = document.querySelector('main');
const mast = document.querySelector('#masthead');
const scope = new AbortController();
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});
window.addEventListener('pagehide', () => scope.abort(), { once: true });
const mastChildren = [h('strong', {}, '山地补水')];
if (!sub) {
  mastChildren.push(h('nav', { 'aria-label': '调度导航' },
    anchor('/', '井边调度'), anchor('/map', '路况图'), anchor('/qingshipo', '青石坡值勤'), anchor('/history', '班次证据')));
}
mast.replaceChildren(...mastChildren);
async function openPage() {
  if (sub) return mobile(main, sub[1], scope.signal);
  if (gate || sectionBoard) {
    const module = await import('./gate-view.js');
    return module.show(main, scope.signal, gate ? gate[1] : null);
  }
  if (Object.hasOwn(routes, path)) {
    const module = await routes[path]();
    await module.show(main, scope.signal);
  }
}
openPage().catch(err => {
  if (!scope.signal.aborted) main.replaceChildren(status(err.message, true), anchor('/', '返回井边调度'));
});
