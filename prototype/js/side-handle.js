// Collapse handle for the right-hand options panel (page-only; press ] to toggle).
(() => {
  const css = document.createElement('style');
  css.textContent = `.app.sidecollapsed{grid-template-columns:1fr 0 !important}.app.sidecollapsed>aside{display:none}
#sideHandle{position:fixed;top:50%;transform:translateY(-50%);right:340px;z-index:30;width:16px;height:56px;padding:0;border:1px solid #444;border-right:none;border-radius:8px 0 0 8px;background:#1b1b1bee;color:var(--muted,#999);font:12px system-ui,sans-serif;cursor:pointer}
#sideHandle:hover{color:var(--fg,#eee);background:#262626}body.sidecollapsed #sideHandle{right:0}`;
  document.head.append(css);
  const app = document.querySelector('.app'), h = document.createElement('button');
  h.id = 'sideHandle'; h.title = 'Collapse or expand the options panel ( ] )'; document.body.append(h);
  const set = c => { app.classList.toggle('sidecollapsed', c); document.body.classList.toggle('sidecollapsed', c); h.textContent = c ? '\u2039' : '\u203A'; try { localStorage.setItem('fx.sideCollapsed', c ? '1' : '0'); } catch {} dispatchEvent(new Event('resize')); };
  h.onclick = () => set(!app.classList.contains('sidecollapsed'));
  addEventListener('keydown', e => { if (e.key === ']' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) set(!app.classList.contains('sidecollapsed')); });
  let saved = false; try { saved = localStorage.getItem('fx.sideCollapsed') === '1'; } catch {}
  set(saved);
})();
