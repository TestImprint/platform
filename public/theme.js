(function () {
  try {
    var t = localStorage.getItem("theme");
    // If explicitly light, remove dark mode. Otherwise default to dark.
    if (t === "light") {
      document.documentElement.classList.remove("dark");
    }
  } catch (e) {}
})();
