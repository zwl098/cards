(() => {
  'use strict';
  let timeout;
  function previewOnly(event) {
    if (!event.target.closest('#pouch')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'click' || (event.type === 'keydown' && ['Enter',' '].includes(event.key))) {
      const status = document.getElementById('previewStatus');
      status.hidden = false;
      clearTimeout(timeout);
      timeout = setTimeout(() => status.hidden = true, 2600);
    }
  }
  for (const type of ['pointerdown','click','keydown']) document.addEventListener(type, previewOnly, true);
})();
