const get = id => document.getElementById(id);
const standard = get("standard-delivery");
const express = get("express-delivery");
function choose(priority) {
  standard.setAttribute("aria-pressed", !priority);
  express.setAttribute("aria-pressed", priority);
  get("total").value = priority ? "$30.00" : "$24.00";
  get("delivery").textContent = priority ? "Express delivery" : "Standard delivery";
}
standard.onclick = () => choose(false);
express.onclick = () => choose(true);
get("place-order").onclick = () => {
  get("paid").textContent = get("total").value;
  get("checkout").hidden = true;
  get("confirmation").hidden = false;
  get("receipt").focus();
};
get("reset").onclick = () => {
  choose(false);
  get("confirmation").hidden = true;
  get("checkout").hidden = false;
  standard.focus();
};
choose(false);
