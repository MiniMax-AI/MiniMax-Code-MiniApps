/* First-paint theme bootstrap.
 *
 * This has to be a separate file, not an inline <script>: the host serves the
 * page with `script-src 'self'` (no 'unsafe-inline'), so an inline script is
 * silently blocked. A same-origin file is allowed and still runs before the
 * stylesheet paints, which is what keeps a light host from flashing dark.
 */
(function () {
  var root = document.documentElement;
  var value = null;
  try { value = localStorage.getItem('airterm.theme'); } catch (error) { value = null; }
  if (value !== 'dark' && value !== 'light') {
    var light = false;
    try { light = window.matchMedia('(prefers-color-scheme: light)').matches; } catch (error) { light = false; }
    value = light ? 'light' : 'dark';
  }
  root.dataset.theme = value;
  root.style.colorScheme = value;
})();
