const form = document.querySelector("#clock-form");
const pinDisplay = document.querySelector("#pin-display");
const pinError = document.querySelector("#pin-error");
const keypad = document.querySelector("#keypad");
const poSelect = document.querySelector("#po");
const poError = document.querySelector("#po-error");
const inButton = document.querySelector("#clock-in");
const outButton = document.querySelector("#clock-out");
const result = document.querySelector("#result");
const resultKicker = document.querySelector("#result-kicker");
const resultAction = document.querySelector("#result-action");
const resultWorker = document.querySelector("#result-worker");
const resultPo = document.querySelector("#result-po");
const resultTime = document.querySelector("#result-time");
const resultHours = document.querySelector("#result-hours");
const resultHoursValue = document.querySelector("#result-hours-value");
const resultChicago = document.querySelector("#result-chicago");
const resultServer = document.querySelector("#result-server");

let pin = "";
let busy = false;
let purchaseOrders = [];

function syncPinDisplay() {
  pinDisplay.textContent = pin.padEnd(4, "•").split("").join(" ");
}

function sync() {
  const pinReady = /^\d{4}$/.test(pin);
  const poReady = Boolean(poSelect.value);
  pinError.textContent = pin && !pinReady ? "PIN must be exactly 4 digits" : "";
  poError.textContent = "";
  inButton.disabled = !(pinReady && poReady && !busy);
  outButton.disabled = !(pinReady && !busy);
  return { pinReady, poReady };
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

function showSuccess(entry, action) {
  result.hidden = false;
  result.dataset.state = "ok";
  resultKicker.textContent = "Saved";
  resultAction.textContent = action === "IN" ? "CLOCK IN" : "CLOCK OUT";
  resultWorker.textContent = entry.worker?.name || "";
  resultPo.textContent = entry.po;
  const stamp = action === "IN" ? entry.clockIn : entry.clockOut;
  resultTime.textContent = prettyChicago(stamp?.chicagoTime);
  if (action === "OUT" && entry.hours != null) {
    resultHours.hidden = false;
    resultHoursValue.textContent = String(entry.hours);
  } else {
    resultHours.hidden = true;
    resultHoursValue.textContent = "";
  }
  resultChicago.textContent = stamp ? `Chicago: ${stamp.chicagoTime}` : "";
  resultServer.textContent = stamp ? `Server: ${stamp.timestamp}` : "";
}

function showFailure(message) {
  result.hidden = false;
  result.dataset.state = "error";
  resultKicker.textContent = "Not saved";
  resultAction.textContent = message;
  resultWorker.textContent = "";
  resultPo.textContent = "";
  resultTime.textContent = "";
  resultHours.hidden = true;
  resultHoursValue.textContent = "";
  resultChicago.textContent = "";
  resultServer.textContent = "";
}

function fillPurchaseOrders(list) {
  purchaseOrders = list || [];
  const current = poSelect.value;
  poSelect.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = purchaseOrders.length ? "Select a PO or job" : "No PO numbers yet — ask admin";
  poSelect.appendChild(placeholder);
  for (const po of purchaseOrders) {
    const option = document.createElement("option");
    option.value = po.code;
    option.textContent = po.label ? `${po.code} — ${po.label}` : po.code;
    poSelect.appendChild(option);
  }
  if (current && purchaseOrders.some((po) => po.code === current)) {
    poSelect.value = current;
  }
  sync();
}

async function loadPurchaseOrders() {
  try {
    const response = await fetch("/api/pos");
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "failed");
    fillPurchaseOrders(body.purchaseOrders || []);
  } catch {
    fillPurchaseOrders([]);
    poError.textContent = "Could not load PO list.";
  }
}

async function clock(action) {
  const { pinReady, poReady } = sync();
  if (!pinReady || busy) return;
  if (action === "IN" && !poReady) return;
  busy = true;
  sync();
  try {
    const payload = { pin, action };
    if (action === "IN") payload.po = poSelect.value;
    const response = await fetch("/api/clock", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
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
    showSuccess(body.entry, action);
    pin = "";
    syncPinDisplay();
  } catch {
    showFailure("Could not reach the server. Try again.");
  } finally {
    busy = false;
    sync();
  }
}

keypad.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-key]");
  if (!button || busy) return;
  const key = button.dataset.key;
  if (key === "clear") pin = "";
  else if (key === "back") pin = pin.slice(0, -1);
  else if (/^\d$/.test(key) && pin.length < 4) pin += key;
  syncPinDisplay();
  sync();
});

poSelect.addEventListener("change", sync);
form.addEventListener("submit", (event) => event.preventDefault());
inButton.addEventListener("click", () => clock("IN"));
outButton.addEventListener("click", () => clock("OUT"));

syncPinDisplay();
sync();
loadPurchaseOrders();
