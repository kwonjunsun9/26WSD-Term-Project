// Plays the opening animation once per browser tab. It starts before the first paint, so the page never flashes.
// "DO Eat!" moves into the page title, then the attention goes to the invite field.
(() => {
  const root = document.documentElement;
  const key = 'do-eat-intro-seen';
  const moveDelayMs = 1500;
  const moveMs = 700;
  const settleMs = 1100;
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
  } catch {
    // Without storage the animation would repeat on every visit.
    return;
  }
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  root.dataset.intro = 'play';

  const skipEvents = ['pointerdown', 'keydown', 'wheel'];
  let timer;
  function finish() {
    clearTimeout(timer);
    delete root.dataset.intro;
    for (const type of skipEvents) removeEventListener(type, finish);
  }
  for (const type of skipEvents) addEventListener(type, finish, { passive: true });

  async function move() {
    const name = document.querySelector('.intro p');
    const title = document.querySelector('.hero-title-link');
    const from = name.getBoundingClientRect();
    const to = title.getBoundingClientRect();
    const scale = parseFloat(getComputedStyle(title).fontSize) / parseFloat(getComputedStyle(name).fontSize);
    root.dataset.intro = 'move';
    await name.animate(
      { transform: ['none', `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${scale})`] },
      { duration: moveMs, easing: 'cubic-bezier(0.65, 0, 0.2, 1)', fill: 'forwards' },
    ).finished;
    if (root.dataset.intro !== 'move') return;
    root.dataset.intro = 'settle';
    timer = setTimeout(finish, settleMs);
  }
  document.addEventListener('DOMContentLoaded', () => {
    if (root.dataset.intro) timer = setTimeout(move, moveDelayMs);
  });
})();
