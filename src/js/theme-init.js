// Se ejecuta antes que el stylesheet para aplicar el tema y la paleta guardados sin parpadeo.
(function () {
  var saved = null;
  var palette = null;
  try {
    saved = JSON.parse(localStorage.getItem('sonora:theme'));
  } catch (error) {
    saved = null;
  }
  try {
    palette = JSON.parse(localStorage.getItem('sonora:palette'));
  } catch (error) {
    palette = null;
  }
  var theme = saved === 'light' || saved === 'dark'
    ? saved
    : window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  var palettes = ['purple', 'blue', 'green', 'red', 'yellow', 'orange', 'gray', 'neon'];
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.palette = palettes.indexOf(palette) >= 0 ? palette : 'purple';
})();
