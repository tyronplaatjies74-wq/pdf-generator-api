const $ = (s) => document.querySelector(s);

// The token lives in the URL fragment (never sent to servers or logs). Read it, then remove it from the address bar.
const token = new URLSearchParams(location.hash.slice(1)).get('token');
if (token) history.replaceState(null, '', location.pathname);

let apiKey = '';

function show(id) {
  for (const s of ['#confirm', '#result', '#invalid']) $(s).hidden = s !== id;
}

function say(text, isError) {
  const m = $('#verify-msg');
  m.textContent = text;
  m.classList.toggle('error', Boolean(isError));
}

if (token) show('#confirm');
else show('#invalid');

$('#reveal').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  say('');
  try {
    const res = await fetch('/v1/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const body = await res.json();
    if (res.status === 400) return show('#invalid');
    if (!res.ok) return say('Something went wrong. Please try again.', true);
    apiKey = body.apiKey;
    $('#key-value').textContent = apiKey;
    $('#result-note').textContent = body.note;
    show('#result');
  } catch {
    say('Network error. Please try again.', true);
  } finally {
    btn.disabled = false;
  }
});

$('#copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(apiKey);
    $('#copy').textContent = 'Copied';
  } catch {
    $('#copy').textContent = 'Select and copy the key';
  }
});