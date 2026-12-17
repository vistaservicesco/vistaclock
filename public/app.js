const WORKER_KEY = "vista-clock-worker";
const PO_KEY = "vista-clock-po";
const MODE_KEY = "vista-clock-mode";
const NAME_MAX = 80;
const PO_MAX = 60;
const TOKEN_MAX = 200;

const unlockPanel = document.querySelector("#unlock-panel");
const clockPanel = document.querySelector("#clock-panel");
const unlockForm = document.querySelector("#unlock-form");
const clockForm = document.querySelector("#clock-form");
const tokenInput = document.querySelector("#token");
const workerInput = document.querySelector("#worker");
const poInput = document.querySelector("#po");
const workerLabel = document.querySelector("#worker-label");
const tokenError = document.querySelector("#token-error");
const workerError = document.querySelector("#worker-error");
const poError = document.querySelector("#po-error");
const unlockBtn = document.querySelector("#unlock-btn");
const unlockStatus = document.querySelector("#unlock-status");
const lockBtn = document.querySelector("#lock-btn");
const modeNameBtn = document.querySelector("#mode-name");
const modePinBtn = document.querySelector("#mode-pin");
const inButton = document.querySelector("#clock-in");
const outButton = document.querySelector("#clock-out");
const result = document.querySelector("#result");
const resultKicker = document.querySelector("#result-kicker");
const resultAction = document.querySelector("#result-action");
const resultPo = document.querySelector("#result-po");
const resultTime = document.querySelector("#result-time");
const resultChicago = document.querySelector("#result-chicago");
const resultServer = document.querySelector("#result-server");

let busy = false;
let mode = "pin";

function hasControl(value) {
  return /[\u0000-\u001F\u007F]/.test(value);
}

function parseToken(input) {
  const value = input.trim();
  if (!value) return { ok: false, error: "Admin unlock token is required" };
  if (hasControl(value)) return { ok: false, error: "Admin unlock token contains invalid characters" };
  if (value.length > TOKEN_MAX) return { ok: false, error: "Admin unlock token is too long" };
  return { ok: true, value };
}

function parseWorker(input, workerMode) {
  const value = input.trim();
  if (workerMode === "pin") {
    if (!value) return { ok: false, error: "4-digit PIN is required" };
    if (!/^\d{4}$/.test(value)) return { ok: false, error: "PIN must be exactly 4 digits" };
    return { ok: true, value, kind: "pin" };
  }
  if (!value) return { ok: false, error: "Name is required" };
  if (hasControl(value)) return { ok: false, error: "Name contains invalid characters" };
  if (/^\d+$/.test(value)) {
    if (!/^\d{4}$/.test(value)) return { ok: false, error: "PIN must be exactly 4 digits" };
    return { ok: true, value, kind: "pin" };
  }
  if (value.length > NAME_MAX) return { ok: false, error: "Name must be 80 characters or fewer" };
  return { ok: true, value, kind: "name" };
}

function parsePo(input) {
  const value = input.trim();
  if (!value) return { ok: false, error: "PO number / job name is required" };
  if (hasControl(value)) return { ok: false, error: "PO number / job name contains invalid characters" };
  if (value.length > PO_MAX) return { ok: false, error: "PO number / job name must be 60 characters or fewer" };
  return { ok: true, value };
}

function readStored(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function writeStored(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* private mode */
  }
}

function applyMode(next) {
  mode = next === "name" ? "name" : "pin";
  writeStored(MODE_KEY, mode);
  modeNameBtn.setAttribute("aria-pressed", mode === "name" ? "true" : "false");
  modePinBtn.setAttribute("aria-pressed", mode === "pin" ? "true" : "false");
  if (mode === "pin") {
    workerLabel.textContent = "4-digit PIN";
    workerInput.maxLength = 4;
    workerInput.inputMode = "numeric";
    workerInput.setAttribute("pattern", "[0-9]*");
    workerInput.setAttribute("autocomplete", "one-time-code");
    workerInput.setAttribute("enterkeyhint", "next");
    if (!/^\d{0,4}$/.test(workerInput.value)) workerInput.value = workerInput.value.replace(/\D/g, "").slice(0, 4);
  } else {
    workerLabel.textContent = "Name";
    workerInput.maxLength = NAME_MAX;
    workerInput.inputMode = "text";
    workerInput.removeAttribute("pattern");
    workerInput.setAttribute("autocomplete", "username");
    workerInput.setAttribute("enterkeyhint", "next");
  }
  syncClock();
}

function syncUnlock() {
  const token = parseToken(tokenInput.value);
  tokenError.textContent = tokenInput.value.trim() && !token.ok ? token.error : "";
  unlockBtn.disabled = !token.ok || busy;
  return { token, ready: token.ok };
}

function syncClock() {
  const worker = parseWorker(workerInput.value, mode);
  const po = parsePo(poInput.value);
  workerError.textContent = workerInput.value.trim() && !worker.ok ? worker.error : "";
  poError.textContent = poInput.value.trim() && !po.ok ? po.error : "";
  const ready = worker.ok && po.ok && !busy;
  inButton.disabled = !ready;
  outButton.disabled = !ready;
  if (worker.ok) writeStored(WORKER_KEY, worker.value);
  else if (!workerInput.value.trim()) writeStored(WORKER_KEY, "");
  if (po.ok) writeStored(PO_KEY, po.value);
  else if (!poInput.value.trim()) writeStored(PO_KEY, "");
  return { worker, po, ready: worker.ok && po.ok };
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

function showSuccess(entry) {
  result.hidden = false;
  result.dataset.state = "ok";
  resultKicker.textContent = "Saved";
  resultAction.textContent = entry.action === "IN" ? "CLOCK IN" : "CLOCK OUT";
  resultPo.textContent = entry.po;
  resultTime.textContent = prettyChicago(entry.chicagoTime);
  resultChicago.textContent = `Chicago: ${entry.chicagoTime}`;
  resultServer.textContent = `Server: ${entry.timestamp}`;
}

function showFailure(message) {
  result.hidden = false;
  result.dataset.state = "error";
  resultKicker.textContent = "Not saved";
  resultAction.textContent = message;
  resultPo.textContent = "";
  resultTime.textContent = "";
  resultChicago.textContent = "";
  resultServer.textContent = "";
}

function showLocked() {
  unlockPanel.hidden = false;
  clockPanel.hidden = true;
  unlockStatus.textContent = "";
  syncUnlock();
}

function showUnlocked() {
  unlockPanel.hidden = true;
  clockPanel.hidden = false;
  unlockStatus.textContent = "";
  tokenInput.value = "";
  syncClock();
}

async function refreshSession() {
  try {
    const response = await fetch("/api/session", { credentials: "same-origin" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      showLocked();
      if (response.status === 503) unlockStatus.textContent = body.error || "Admin unlock is not configured.";
      return;
    }
    if (body.unlocked) showUnlocked();
    else showLocked();
  } catch {
    showLocked();
    unlockStatus.textContent = "Could not reach the server.";
  }
}

async function unlock(event) {
  event.preventDefault();
  const { token, ready } = syncUnlock();
  if (!ready || busy) return;
  busy = true;
  syncUnlock();
  unlockStatus.textContent = "";
  try {
    const response = await fetch("/api/unlock", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token.value}`,
      },
      body: "{}",
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      unlockStatus.textContent = body.error || "Could not unlock.";
      return;
    }
    showUnlocked();
  } catch {
    unlockStatus.textContent = "Could not reach the server.";
  } finally {
    busy = false;
    syncUnlock();
  }
}

async function lock() {
  if (busy) return;
  busy = true;
  try {
    await fetch("/api/lock", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  } catch {
    /* still show locked UI */
  } finally {
    busy = false;
    result.hidden = true;
    showLocked();
  }
}

async function clock(action) {
  const { worker, po, ready } = syncClock();
  if (!ready || busy) return;
  busy = true;
  syncClock();
  try {
    const response = await fetch("/api/clock", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ worker: worker.value, po: po.value, action }),
    });
    let body = {};
    try {
      body = await response.json();
    } catch {
      body = {};
    }
    if (response.status === 401) {
      showFailure("Device is locked. Ask an admin to unlock.");
      showLocked();
      return;
    }
    if (!response.ok) {
      showFailure(body.error || "Could not save. Try again.");
      return;
    }
    showSuccess(body.entry);
  } catch {
    showFailure("Could not reach the server. Try again.");
  } finally {
    busy = false;
    syncClock();
  }
}

const storedMode = readStored(MODE_KEY);
applyMode(storedMode === "name" ? "name" : "pin");
workerInput.value = readStored(WORKER_KEY);
poInput.value = readStored(PO_KEY);

tokenInput.addEventListener("input", syncUnlock);
workerInput.addEventListener("input", () => {
  if (mode === "pin") workerInput.value = workerInput.value.replace(/\D/g, "").slice(0, 4);
  syncClock();
});
poInput.addEventListener("input", syncClock);
modeNameBtn.addEventListener("click", () => applyMode("name"));
modePinBtn.addEventListener("click", () => applyMode("pin"));
unlockForm.addEventListener("submit", unlock);
clockForm.addEventListener("submit", (event) => event.preventDefault());
lockBtn.addEventListener("click", lock);
inButton.addEventListener("click", () => clock("IN"));
outButton.addEventListener("click", () => clock("OUT"));

refreshSession();
