/* Apply a saved theme before first paint. No saved choice means follow prefers-color-scheme. */
(function () {
  try {
    var saved = localStorage.getItem("sb-theme");
    if (saved === "light" || saved === "dark") {
      document.documentElement.setAttribute("data-theme", saved);
    }
  } catch (e) {
    /* storage unavailable: follow the system setting */
  }
})();
