const TOKEN_KEY = "vista-clock-admin-token";

const loginPanel = document.querySelector("#login-panel");
const adminPanel = document.querySelector("#admin-panel");
const loginForm = document.querySelector("#login-form");
const passwordInput = document.querySelector("#admin-password");
const loginError = document.querySelector("#login-error");
const adminStatus = document.querySelector("#admin-status");
const openShifts = document.querySelector("#open-shifts");
const workerForm = document.querySelector("#worker-form");
const workerName = document.querySelector("#worker-name");
const workerPin = document.querySelector("#worker-pin");
const workerList = document.querySelector("#worker-list");
const poForm = document.querySelector("#po-form");
const poCode = document.querySelector("#po-code");
const poLabel = document.querySelector("#po-label");
const poImportForm = document.querySelector("#po-import-form");
const poList = document.querySelector("#po-list");

function readToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

function writeToken(token) {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode */
  }
}

function authHeaders() {
  const token = readToken();
  return token ? { authorization: `Bearer ${token}` } : {};
}

function setStatus(message, isError = false) {
  adminStatus.textContent = message || "";
  adminStatus.dataset.state = isError ? "error" : "ok";
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...authHeaders(),
      ...(options.headers || {}),
    },
  });
  let body = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  if (response.status === 401) {
    writeToken("");
    showLogin();
  }
  return { response, body };
}

function showLogin() {
  loginPanel.hidden = false;
  adminPanel.hidden = true;
}

function showAdmin() {
  loginPanel.hidden = true;
  adminPanel.hidden = false;
}

function prettyChicago(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso || "");
  if (!match) return iso || "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  let hour = Number(match[4]);
  const suffix = hour >= 12 ? "PM" : "AM";
  hour = hour % 12 || 12;
  return `${months[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}, ${hour}:${match[5]} ${suffix} CT`;
}

function renderOpenShifts(shifts) {
  openShifts.innerHTML = "";
  if (!shifts.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "Nobody is clocked in.";
    openShifts.appendChild(empty);
    return;
  }
  for (const shift of shifts) {
    const item = document.createElement("li");
    item.innerHTML = `<strong></strong><span></span>`;
    item.querySelector("strong").textContent = `${shift.worker.name} · ${shift.po}`;
    item.querySelector("span").textContent = `In since ${prettyChicago(shift.clockIn.chicagoTime)}`;
    openShifts.appendChild(item);
  }
}

function renderWorkers(workers) {
  workerList.innerHTML = "";
  if (!workers.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "No workers yet.";
    workerList.appendChild(empty);
    return;
  }
  for (const worker of workers) {
    const item = document.createElement("li");
    item.className = "row";
    const info = document.createElement("div");
    info.innerHTML = `<strong></strong><span>PIN set</span>`;
    info.querySelector("strong").textContent = worker.name;
    const reset = document.createElement("button");
    reset.type = "button";
    reset.textContent = "Reset PIN";
    reset.addEventListener("click", async () => {
      const next = window.prompt(`New 4-digit PIN for ${worker.name}`);
      if (next == null) return;
      const { response, body } = await api(`/api/admin/workers/${encodeURIComponent(worker.id)}/pin`, {
        method: "POST",
        body: JSON.stringify({ pin: next }),
      });
      if (!response.ok) {
        setStatus(body.error || "Could not reset PIN.", true);
        return;
      }
      setStatus(`PIN updated for ${worker.name}.`);
      await refresh();
    });
    item.appendChild(info);
    item.appendChild(reset);
    workerList.appendChild(item);
  }
}

function renderPos(purchaseOrders) {
  poList.innerHTML = "";
  if (!purchaseOrders.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "No PO numbers yet.";
    poList.appendChild(empty);
    return;
  }
  for (const po of purchaseOrders) {
    const item = document.createElement("li");
    item.innerHTML = `<strong></strong><span></span>`;
    item.querySelector("strong").textContent = po.code;
    item.querySelector("span").textContent = [po.label, po.source].filter(Boolean).join(" · ");
    poList.appendChild(item);
  }
}

async function refresh() {
  const [open, workers, pos] = await Promise.all([
    api("/api/admin/open-shifts"),
    api("/api/admin/workers"),
    api("/api/admin/pos"),
  ]);
  if (!open.response.ok || !workers.response.ok || !pos.response.ok) {
    setStatus("Could not load admin data.", true);
    return;
  }
  renderOpenShifts(open.body.shifts || []);
  renderWorkers(workers.body.workers || []);
  renderPos(pos.body.purchaseOrders || []);
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.textContent = "";
  const password = passwordInput.value;
  const { response, body } = await api("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ password }),
    headers: { "content-type": "application/json" },
  });
  if (!response.ok) {
    loginError.textContent = body.error || "Could not sign in.";
    return;
  }
  writeToken(password);
  passwordInput.value = "";
  showAdmin();
  setStatus("Signed in.");
  await refresh();
});

workerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const { response, body } = await api("/api/admin/workers", {
    method: "POST",
    body: JSON.stringify({ name: workerName.value, pin: workerPin.value }),
  });
  if (!response.ok) {
    setStatus(body.error || "Could not add worker.", true);
    return;
  }
  workerName.value = "";
  workerPin.value = "";
  setStatus(`Added ${body.worker.name}.`);
  await refresh();
});

poForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const { response, body } = await api("/api/admin/pos", {
    method: "POST",
    body: JSON.stringify({ code: poCode.value, label: poLabel.value }),
  });
  if (!response.ok) {
    setStatus(body.error || "Could not add PO.", true);
    return;
  }
  poCode.value = "";
  poLabel.value = "";
  setStatus(`Added PO ${body.purchaseOrder.code}.`);
  await refresh();
});

poImportForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const { response, body } = await api("/api/admin/pos/import", { method: "POST", body: "{}" });
  if (!response.ok) {
    setStatus(body.error || "Could not import PO numbers.", true);
    return;
  }
  setStatus(`Imported ${body.imported} PO number(s) from the job-costing logs folder.`);
  await refresh();
});

if (readToken()) {
  showAdmin();
  refresh();
} else {
  showLogin();
}
