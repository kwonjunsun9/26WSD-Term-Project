(() => {
  const root = document.documentElement;
  try {
    root.toggleAttribute('data-dark', localStorage.getItem('do-eat-theme') === 'dark');
  } catch {
    // The current page still supports theme switching without browser storage.
  }

  document.addEventListener('DOMContentLoaded', () => {
    const theme = document.querySelector('#theme');
    if (!theme) return;
    theme.setAttribute('aria-pressed', String(root.hasAttribute('data-dark')));
    theme.addEventListener('click', () => {
      const dark = root.toggleAttribute('data-dark');
      theme.setAttribute('aria-pressed', String(dark));
      try {
        localStorage.setItem('do-eat-theme', dark ? 'dark' : 'light');
      } catch {
        // Keep the chosen theme on the current page.
      }
    });
  });
})();
