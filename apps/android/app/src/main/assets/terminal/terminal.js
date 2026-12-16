/* global Terminal, FitAddon, RelayTerminal, ResizeObserver, setTimeout, clearTimeout, document, window, atob, btoa, TextEncoder */
const DARK = { background: '#16181c', foreground: '#d7dce3', cursor: '#d7dce3' };
const LIGHT = { background: '#fbfbf8', foreground: '#1f2328', cursor: '#1f2328' };

const term = new Terminal({
  fontFamily: 'monospace',
  fontSize: 13,
  cursorBlink: true,
  scrollback: 5000,
  allowProposedApi: false,
  theme: DARK,
});
const fitAddon = new FitAddon.FitAddon();
term.loadAddon(fitAddon);
term.open(document.getElementById('t'));
term.parser.registerOscHandler(52, () => true);

let ctrl = false;

function send(bytes) {
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, i + CHUNK);
    let bin = '';
    for (let j = 0; j < slice.length; j++) bin += String.fromCharCode(slice[j]);
    RelayTerminal.input(btoa(bin));
  }
}

term.onData(d => {
  if (ctrl && d.length === 1) {
    const c = d.toUpperCase().charCodeAt(0);
    if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64);
    else if (d === ' ') d = '\x00';
    ctrl = false;
  }
  send(new TextEncoder().encode(d));
});
term.onBinary(s => send(Uint8Array.from(s, ch => ch.charCodeAt(0) & 255)));

function fit() {
  // Fit throws while the WebView is still 0px tall; the next resize retries.
  try { fitAddon.fit(); } catch { /* not laid out yet */ }
  RelayTerminal.resize(term.cols, term.rows);
}

fit();
let resizeTimer = null;
new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(fit, 50);
}).observe(document.getElementById('t'));

window.relayWrite = (b64, full) => {
  if (full) term.reset();
  term.write(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
};
window.relayTheme = (dark, size) => {
  term.options.theme = dark ? DARK : LIGHT;
  term.options.fontSize = size;
  document.body.style.background = (dark ? DARK : LIGHT).background;
  fit();
};
window.relayCtrl = on => { ctrl = !!on; };
window.relayFocus = () => term.focus();
window.relayKey = s => send(new TextEncoder().encode(s));