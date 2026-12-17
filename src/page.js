export function renderPage() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="theme-color" content="#1F2933">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="apple-mobile-web-app-title" content="Vista Clock">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png">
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
        <label for="worker">4-digit PIN</label>
        <input id="worker" name="worker" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocapitalize="off" autocomplete="one-time-code" enterkeyhint="next" required>
        <p id="worker-error" class="error" role="alert"></p>
      </div>
      <div class="field">
        <label for="po">PO number</label>
        <input id="po" name="po" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="60" autocapitalize="off" autocomplete="off" enterkeyhint="done" required>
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
      <p class="meta"><span>PO number</span><strong id="result-po"></strong></p>
      <p class="meta"><span>Time</span><strong id="result-time"></strong></p>
      <p id="result-chicago" class="iso"></p>
      <p id="result-server" class="iso"></p>
    </section>
  </main>
  <script src="/app.js"></script>
</body>
</html>
`;
}
