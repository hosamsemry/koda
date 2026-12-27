try {
  var raw =
    localStorage.getItem("koda-ui-state") ||
    localStorage.getItem("getman-ui-state");
  var parsed = raw ? JSON.parse(raw) : null;
  var mode = parsed && parsed.state && parsed.state.theme;
  if (mode === "light") {
    document.documentElement.classList.remove("dark");
    document.documentElement.classList.add("light");
  }
} catch (e) {}
