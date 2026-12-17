const PO_KEY = "vista-clock-po";
const PO_MAX = 60;

const form = document.querySelector("#clock-form");
const workerInput = document.querySelector("#worker");
const poInput = document.querySelector("#po");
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

function parseWorker(input) {
  const value = input.trim();
  if (!value) return { ok: false, error: "4-digit PIN is required" };
  if (hasControl(value)) return { ok: false, error: "PIN contains invalid characters" };
  if (!/^\d{4}$/.test(value)) return { ok: false, error: "PIN must be exactly 4 digits" };
  return { ok: true, value, kind: "pin" };
}

function parsePo(input) {
  const value = input.trim();
  if (!value) return { ok: false, error: "PO number is required" };
  if (hasControl(value)) return { ok: false, error: "PO number contains invalid characters" };
  if (!/^\d+$/.test(value)) return { ok: false, error: "PO number must be digits only" };
  if (value.length > PO_MAX) return { ok: false, error: "PO number must be 60 digits or fewer" };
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

function clearStoredPin() {
  try {
    localStorage.removeItem("vista-clock-worker");
    localStorage.removeItem("vista-clock-token");
    localStorage.removeItem("vista-clock-mode");
  } catch {
    /* private mode */
  }
}

function sync() {
  const worker = parseWorker(workerInput.value);
  const po = parsePo(poInput.value);
  workerError.textContent = workerInput.value.trim() && !worker.ok ? worker.error : "";
  poError.textContent = poInput.value.trim() && !po.ok ? po.error : "";
  const ready = worker.ok && po.ok && !busy;
  inButton.disabled = !ready;
  outButton.disabled = !ready;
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

async function clock(action) {
  const { worker, po, ready } = sync();
  if (!ready || busy) return;
  busy = true;
  sync();
  try {
    const response = await fetch("/api/clock", {
      method: "POST",
      headers: { "content-type": "application/json" },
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
    workerInput.value = "";
    sync();
  } catch {
    showFailure("Could not reach the server. Try again.");
  } finally {
    busy = false;
    sync();
  }
}

clearStoredPin();
workerInput.value = "";
poInput.value = readStored(PO_KEY).replace(/\D/g, "").slice(0, PO_MAX);
workerInput.addEventListener("input", () => {
  workerInput.value = workerInput.value.replace(/\D/g, "").slice(0, 4);
  sync();
});
poInput.addEventListener("input", () => {
  poInput.value = poInput.value.replace(/\D/g, "").slice(0, PO_MAX);
  sync();
});
form.addEventListener("submit", (event) => event.preventDefault());
inButton.addEventListener("click", () => clock("IN"));
outButton.addEventListener("click", () => clock("OUT"));
sync();
