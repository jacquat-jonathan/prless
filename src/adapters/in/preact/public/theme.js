// Set the theme and code size before first paint so the page never flashes the wrong one.
try {
  var t = localStorage.getItem('reviewer.theme');
  if (!t) t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  var s = JSON.parse(localStorage.getItem('reviewer.settings') || '{}');
  if (typeof s.fontSize === 'number') document.documentElement.style.setProperty('--code-size', Math.min(s.fontSize, 15) + 'px');
} catch {}
