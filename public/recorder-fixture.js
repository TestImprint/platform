const log = (msg) => {
  const el = document.getElementById('log');
  el.textContent += '[' + new Date().toLocaleTimeString() + '] ' + msg + '\n';
  el.scrollTop = el.scrollHeight;
};
const pathEl = document.getElementById('path');
const syncPath = () => pathEl.textContent = location.pathname + location.search + location.hash;

document.getElementById('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  log('form submitted');
});
document.getElementById('push-state').onclick = () => { history.pushState({}, '', '/page-2'); syncPath(); log('pushState /page-2'); };
document.getElementById('replace-state').onclick = () => { history.replaceState({}, '', '/page-3'); syncPath(); log('replaceState /page-3'); };
window.addEventListener('popstate', () => { syncPath(); log('popstate'); });

// Log every relevant event the recorder should see.
['click','change','input','keydown','submit'].forEach((ev) => {
  document.addEventListener(ev, (e) => {
    if (ev === 'keydown' && e.key !== 'Enter') return;
    const t = e.target;
    const label = t.tagName + (t.name ? '[name=' + t.name + ']' : t.id ? '#' + t.id : '');
    log(ev + ' → ' + label);
  }, true);
});
