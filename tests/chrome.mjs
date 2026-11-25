import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const DESKTOP = { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false };

export async function launchChrome(root, webPort, debugPort) {
  const children = [];
  const run = (command, args) => {
    const child = spawn(command, args, { stdio: 'ignore' });
    children.push(child);
    return child;
  };
  run('python3', ['-m', 'http.server', String(webPort), '--bind', '127.0.0.1', '--directory', root]);
  const profile = mkdtempSync(join(tmpdir(), 'quiet-beams-chrome-'));
  run('google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, 'about:blank',
  ]);
  const waitFor = async (url) => {
    for (let attempt = 0; attempt < 150; attempt += 1) {
      try {
        const response = await fetch(url);
        if (response.ok) return response;
      } catch {
        await sleep(100);
      }
    }
    throw new Error(`no response from ${url}`);
  };
  await waitFor(`http://127.0.0.1:${webPort}/index.html`);
  const targets = await (await waitFor(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const page = targets.find((target) => target.type === 'page');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const problems = [];
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    } else if (message.method === 'Runtime.exceptionThrown') {
      problems.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      problems.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '));
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId;
    nextId += 1;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const open = async (viewport, query = '?test=1') => {
    await send('Emulation.setDeviceMetricsOverride', viewport);
    await send('Page.navigate', { url: `http://127.0.0.1:${webPort}/index.html${query}` });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await sleep(100);
      if (await evaluate('Boolean(globalThis.quietBeamsTest)').catch(() => false)) return;
    }
    throw new Error('test hook never appeared');
  };
  const close = () => {
    socket.close();
    children.forEach((child) => child.kill());
  };
  return { send, evaluate, open, close, problems };
}
