const TOKEN_KEY = "vista-clock-token";
const WORKER_KEY = "vista-clock-worker";
const PO_KEY = "vista-clock-po";
const NAME_MAX = 80;
const PO_MAX = 60;
const TOKEN_MAX = 200;

const form = document.querySelector("#clock-form");
const tokenInput = document.querySelector("#token");
const workerInput = document.querySelector("#worker");
const poInput = document.querySelector("#po");
const tokenError = document.querySelector("#token-error");
const workerError = document.querySelector("#worker-error");
const poError = document.querySelector("#po-error");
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

function hasControl(value) {
  return /[\u0000-\u001F\u007F]/.test(value);
}

function parseToken(input) {
  const value = input.trim();
  if (!value) return { ok: false, error: "Sign-in token is required" };
  if (hasControl(value)) return { ok: false, error: "Sign-in token contains invalid characters" };
  if (value.length > TOKEN_MAX) return { ok: false, error: "Sign-in token is too long" };
  return { ok: true, value };
}

function parseWorker(input) {
  const value = input.trim();
  if (!value) return { ok: false, error: "Name or 4-digit PIN is required" };
  if (hasControl(value)) return { ok: false, error: "Name or PIN contains invalid characters" };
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

function sync() {
  const token = parseToken(tokenInput.value);
  const worker = parseWorker(workerInput.value);
  const po = parsePo(poInput.value);
  tokenError.textContent = tokenInput.value.trim() && !token.ok ? token.error : "";
  workerError.textContent = workerInput.value.trim() && !worker.ok ? worker.error : "";
  poError.textContent = poInput.value.trim() && !po.ok ? po.error : "";
  const ready = token.ok && worker.ok && po.ok && !busy;
  inButton.disabled = !ready;
  outButton.disabled = !ready;
  if (token.ok) writeStored(TOKEN_KEY, token.value);
  else if (!tokenInput.value.trim()) writeStored(TOKEN_KEY, "");
  if (worker.ok) writeStored(WORKER_KEY, worker.value);
  else if (!workerInput.value.trim()) writeStored(WORKER_KEY, "");
  if (po.ok) writeStored(PO_KEY, po.value);
  else if (!poInput.value.trim()) writeStored(PO_KEY, "");
  return { token, worker, po, ready: token.ok && worker.ok && po.ok };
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

async function clock(action) {
  const { token, worker, po, ready } = sync();
  if (!ready || busy) return;
  busy = true;
  sync();
  try {
    const response = await fetch("/api/clock", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token.value}`,
      },
      body: JSON.stringify({ worker: worker.value, po: po.value, action }),
    });
    let body = {};
    try {
      body = await response.json();
    } catch {
      body = {};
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
    sync();
  }
}

tokenInput.value = readStored(TOKEN_KEY);
workerInput.value = readStored(WORKER_KEY);
poInput.value = readStored(PO_KEY);
tokenInput.addEventListener("input", sync);
workerInput.addEventListener("input", sync);
poInput.addEventListener("input", sync);
form.addEventListener("submit", (event) => event.preventDefault());
inButton.addEventListener("click", () => clock("IN"));
outButton.addEventListener("click", () => clock("OUT"));
sync();
