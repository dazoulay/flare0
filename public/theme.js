// Loaded before the stylesheet paints so the chosen theme never flashes the other one.
// Dark is the default; Settings can pin light, or follow the device ("auto").
(() => {
  const metas = () => document.querySelectorAll('meta[name="theme-color"]');
  const saved = () => {
    try {
      return localStorage.getItem('theme') ?? 'dark';
    } catch {
      return 'dark';
    }
  };
  window.applyTheme = (choice) => {
    const theme = ['light', 'dark', 'auto'].includes(choice) ? choice : 'dark';
    document.documentElement.dataset.theme = theme;
    const light = theme === 'light' || (theme === 'auto' && matchMedia('(prefers-color-scheme: light)').matches);
    for (const meta of metas()) meta.content = light ? '#f1f2f5' : '#111215';
  };
  window.applyTheme(saved());
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => window.applyTheme(saved()));
})();
