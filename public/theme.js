// Loaded before the stylesheet paints so the chosen theme never flashes the other one.
// It follows the device ("auto") until Settings, or the welcome's switch, pins light or dark.
(() => {
  const metas = () => document.querySelectorAll('meta[name="theme-color"]');
  const saved = () => {
    try {
      return localStorage.getItem('theme') ?? 'auto';
    } catch {
      return 'auto';
    }
  };
  // Which of the two is on screen now, whatever the choice was.
  window.themeShown = () => {
    const theme = document.documentElement.dataset.theme;
    return theme === 'light' || (theme === 'auto' && matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
  };
  window.applyTheme = (choice) => {
    document.documentElement.dataset.theme = ['light', 'dark', 'auto'].includes(choice) ? choice : 'auto';
    const light = window.themeShown() === 'light';
    for (const meta of metas()) meta.content = light ? '#f1f2f5' : '#111215';
    window.dispatchEvent(new Event('themechange'));
  };
  window.applyTheme(saved());
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => window.applyTheme(saved()));
})();
