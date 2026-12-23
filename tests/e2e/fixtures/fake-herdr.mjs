#!/usr/bin/env node
/* global process, console, Buffer, setInterval */
// A pretend agent terminal: shows a cut-off prompt, opens it in full on Ctrl+A, echoes other keys.
const [, , , , mode] = [...process.argv];
const frame = (text) =>
  console.log(
    JSON.stringify({
      type: 'terminal.frame',
      encoding: 'ansi',
      full: true,
      bytes: Buffer.from(text.replaceAll('\n', '\r\n')).toString('base64'),
    }),
  );
const prompt = 'Run this command?\n\n[- 21 lines] ^a view all\n\n> 1. Yes, proceed\n  2. No\n';
const full =
  Array.from({ length: 21 }, (_, i) => `hidden line ${i + 1}`).join('\n') + '\n\nq to quit';
let keys = '';
frame(prompt);
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (message.type === 'terminal.release') process.exit(0);
    if (message.type !== 'terminal.input') continue;
    const data = Buffer.from(message.bytes, 'base64').toString();
    if (data === '\u0001') frame(full);
    else {
      if (data !== 'q') keys += JSON.stringify(data);
      frame(`${prompt}\nmode ${mode} keys ${keys}`);
    }
  }
});
setInterval(() => {}, 1000);
