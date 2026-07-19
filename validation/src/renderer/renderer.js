"use strict";

window.crealmValidation.getStatus().then((status) => {
  const list = document.querySelector("#status");
  list.replaceChildren();
  for (const [key, value] of Object.entries(status)) {
    const term = document.createElement("dt");
    term.textContent = key;
    const detail = document.createElement("dd");
    detail.textContent = typeof value === "string" ? value : JSON.stringify(value);
    list.append(term, detail);
  }
}).catch(() => {
  const list = document.querySelector("#status dd");
  list.textContent = "Unable to read validation status";
});
