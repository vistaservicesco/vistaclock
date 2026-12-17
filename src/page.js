export function renderPage() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="theme-color" content="#1B2330">
  <title>Vista Services Co.</title>
  <link rel="stylesheet" href="/app.css">
</head>
<body>
  <main>
    <header>
      <p class="brand">Vista Services Co.</p>
      <h1>Clock in / clock out</h1>
    </header>
    <form id="clock-form" autocomplete="off">
      <div class="field">
        <label for="pin-display">4-digit PIN</label>
        <p id="pin-display" class="pin-display" aria-live="polite">••••</p>
        <p id="pin-error" class="error" role="alert"></p>
        <div id="keypad" class="keypad" role="group" aria-label="PIN keypad">
          <button type="button" data-key="1">1</button>
          <button type="button" data-key="2">2</button>
          <button type="button" data-key="3">3</button>
          <button type="button" data-key="4">4</button>
          <button type="button" data-key="5">5</button>
          <button type="button" data-key="6">6</button>
          <button type="button" data-key="7">7</button>
          <button type="button" data-key="8">8</button>
          <button type="button" data-key="9">9</button>
          <button type="button" data-key="clear" class="key-action">Clear</button>
          <button type="button" data-key="0">0</button>
          <button type="button" data-key="back" class="key-action">⌫</button>
        </div>
      </div>
      <div class="field">
        <label for="po">PO number / Job</label>
        <select id="po" name="po" required>
          <option value="">Select a PO or job</option>
        </select>
        <p id="po-error" class="error" role="alert"></p>
      </div>
      <div class="actions">
        <button id="clock-in" type="button" disabled>CLOCK IN</button>
        <button id="clock-out" type="button" disabled>CLOCK OUT</button>
      </div>
    </form>
    <section id="result" class="result" hidden aria-live="polite">
      <p id="result-kicker" class="kicker"></p>
      <p id="result-action" class="action"></p>
      <p class="meta"><span>Worker</span><strong id="result-worker"></strong></p>
      <p class="meta"><span>PO number / Job</span><strong id="result-po"></strong></p>
      <p class="meta"><span>Time</span><strong id="result-time"></strong></p>
      <p id="result-hours" class="meta" hidden><span>Hours</span><strong id="result-hours-value"></strong></p>
      <p id="result-chicago" class="iso"></p>
      <p id="result-server" class="iso"></p>
    </section>
  </main>
  <script src="/app.js"></script>
</body>
</html>
`;
}

export function renderAdminPage() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="theme-color" content="#1B2330">
  <title>Admin · Vista Services Co.</title>
  <link rel="stylesheet" href="/app.css">
</head>
<body>
  <main class="admin">
    <header>
      <p class="brand">Vista Services Co.</p>
      <h1>Admin</h1>
    </header>
    <section id="login-panel">
      <form id="login-form" autocomplete="off">
        <div class="field">
          <label for="admin-password">Admin password</label>
          <input id="admin-password" type="password" autocomplete="current-password" required>
          <p id="login-error" class="error" role="alert"></p>
        </div>
        <button id="login-button" type="submit">Sign in</button>
      </form>
    </section>
    <section id="admin-panel" hidden>
      <p id="admin-status" class="status" aria-live="polite"></p>

      <section class="admin-block">
        <h2>Currently clocked in</h2>
        <ul id="open-shifts" class="list"></ul>
      </section>

      <section class="admin-block">
        <h2>Workers</h2>
        <form id="worker-form" class="inline-form" autocomplete="off">
          <input id="worker-name" type="text" maxlength="80" placeholder="Worker name" required>
          <input id="worker-pin" type="text" inputmode="numeric" pattern="\\d{4}" maxlength="4" placeholder="4-digit PIN" required>
          <button type="submit">Add worker</button>
        </form>
        <ul id="worker-list" class="list"></ul>
      </section>

      <section class="admin-block">
        <h2>PO numbers / jobs</h2>
        <form id="po-form" class="inline-form" autocomplete="off">
          <input id="po-code" type="text" maxlength="60" placeholder="PO or job number" required>
          <input id="po-label" type="text" maxlength="80" placeholder="Label (optional)">
          <button type="submit">Add PO</button>
        </form>
        <form id="po-import-form" class="inline-form" autocomplete="off">
          <button id="po-import-button" type="submit">Import from job-costing logs folder</button>
        </form>
        <ul id="po-list" class="list"></ul>
      </section>
    </section>
  </main>
  <script src="/admin.js"></script>
</body>
</html>
`;
}
