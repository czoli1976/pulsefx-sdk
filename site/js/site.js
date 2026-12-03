(function () {
  const header = document.querySelector('header.top');
  const toggle = document.querySelector('.nav-toggle');
  if (toggle && header) {
    toggle.addEventListener('click', () => {
      const open = header.classList.toggle('is-open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  // Live demo: show the prototype iframe when this server also hosts /samples/playground/.
  const slot = document.querySelector('[data-demo-frame]');
  if (!slot) return;
  const src = '/samples/playground/';
  fetch(src, {method: 'GET', cache: 'no-store'}).then((res) => {
    if (!res.ok) throw new Error(String(res.status));
    const iframe = document.createElement('iframe');
    iframe.src = src;
    iframe.title = 'PulseFX SDK sample page';
    iframe.allow = 'camera; microphone; autoplay; clipboard-read; clipboard-write';
    iframe.setAttribute('allowfullscreen', '');
    slot.replaceChildren(iframe);
  }).catch(() => {
    slot.innerHTML = '<div class="demo-missing"><p>The sample page is not on this server. From the PulseFX SDK checkout run <code>./run.sh 8735</code>, then open <a href="/site/demo/">http://localhost:8735/site/demo/</a> or the prototype directly at <a href="http://localhost:8735/samples/playground/">http://localhost:8735/samples/playground/</a>.</p></div>';
  });
})();
