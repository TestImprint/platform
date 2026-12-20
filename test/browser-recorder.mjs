import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { mock } from 'node:test';
import { WebSocket } from 'ws';
import { chromium } from 'playwright';

const directory = await mkdtemp(join(tmpdir(), 'testimprint-browser-recorder-'));
Object.assign(process.env, {
  DATABASE_URL: 'file:' + join(directory, 'test.db'),
  AUTH_SECRET: 'recorder-fixture-auth-secret-over-32-characters',
  ENVIRONMENT_SECRET_KEY: 'recorder-fixture-encryption-over-32',
  NODE_ENV: 'test',
});
await writeFile(join(directory, 'test.db'), '');
const migration = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
  env: process.env, encoding: 'utf8',
});
assert.equal(migration.status, 0, migration.stderr);

const { prisma } = await import('../src/server/db.ts');
const { createSessionToken } = await import('../src/server/auth.ts');
const { attachCloudRecorder } = await import('../src/server/cloudRecorder.ts');
const { getRecordingSession } = await import('../src/server/recording-sessions.ts');
const { createRunnerContext, executeStep } = await import('../src/lib/runner/step-executor.ts');
const { closeBrowserJourney, browserFramePath } = await import('../src/lib/browser-cloud/context.ts');

const style = `<style>
  body { margin: 0 }
  input, a, button, iframe, div { position: absolute; box-sizing: border-box }
  input { left: 10px; top: 10px; width: 200px; height: 30px }
  a { left: 10px; top: 10px; width: 200px; height: 40px }
  iframe { left: 10px; top: 100px; width: 400px; height: 200px; border: 0 }
  div { left: 500px; width: 400px; height: 30px; font: 20px/30px monospace }
</style>`;
const fixtures = {
  '/frame': `<input id="inside"><input id="password" type="password" style="top:60px">
    <button style="left:250px;top:120px">Blur</button>`,
  '/popup': '<input id="login"><button style="left:250px;top:60px">Blur</button>',
  '/fixture': `<a id="open" href="/popup" target="_blank">Open popup</a>
    <iframe id="payment" src="/frame"></iframe>
    <button style="left:500px;top:300px">Blur</button>
    <div id="copy" class="row" style="top:10px">Inspect this phrase</div>
    <div id="details" class="row" style="top:60px">Name <span id="secret" data-private><span aria-label="private-fixture-label">private-fixture-text</span></span></div>
    <div id="below" style="top:1200px">Below the fold</div>`,
};
const server = createServer((req, res) => {
  if (req.url.startsWith('/unreachable')) return req.socket.destroy();
  if (req.url === '/http-error') res.statusCode = 503;
  res.setHeader('Content-Type', 'text/html');
  res.end(style + (fixtures[req.url] ?? ''));
});
attachCloudRecorder(server);
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const origin = 'http://127.0.0.1:' + server.address().port;
const recorderUrl = origin.replace('http', 'ws') + '/api/record-ws';
const connect = token => new WebSocket(recorderUrl, { headers: { Cookie: 'session=' + token } });

function upgradeStatus(token) {
  return new Promise((resolve, reject) => {
    const connection = connect(token);
    connection.once('open', () => { connection.close(); resolve(101); });
    connection.once('unexpected-response', (_req, res) => { res.resume(); resolve(res.statusCode); });
    connection.once('error', reject);
  });
}

async function wait(check, label) {
  const deadline = Date.now() + 15000;
  while (!check()) {
    if (Date.now() > deadline) throw Error('Recorder fixture timed out: ' + label);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

async function checkStartup(token) {
  async function start(path, check) {
    const socket = connect(token);
    const messages = [];
    socket.on('message', bytes => {
      const message = JSON.parse(bytes.toString());
      if (message.type !== 'frame') messages.push(message);
    });
    try {
      await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
      socket.send(JSON.stringify({ type: 'start', url: origin + path }));
      await check(socket, messages);
    } finally {
      socket.terminate();
    }
  }
  const failure = reason => async (socket, messages) => {
    await wait(() => socket.readyState === WebSocket.CLOSED, reason + ' failure closes socket');
    assert.deepEqual(messages.filter(m => m.type === 'recording-error'), [{ type: 'recording-error', reason }]);
    assert(!messages.some(m => m.type === 'step'), 'Failed startup must not record navigation');
    const session = messages.find(m => m.type === 'recording-session');
    if (session) assert.equal(getRecordingSession(session.sessionId), null, 'Failed startup must release replay data');
  };
  await start('/unreachable?token=private-fixture', failure('navigation'));

  // Hold the browser handle until after the socket has gone away.
  let release, closed = false, contextRequested = false;
  try {
    mock.method(chromium, 'launch', async () => { throw Error('private-fixture launch details'); });
    await start('/fixture', failure('launch'));
    mock.restoreAll();
    mock.method(chromium, 'launch', () => new Promise(resolve => { release = resolve; }));
    await start('/fixture', async socket => {
      await wait(() => release, 'begin launch');
      socket.close();
      await wait(() => socket.readyState === WebSocket.CLOSED, 'disconnect during launch');
      release({
        newContext: async () => { contextRequested = true; },
        close: async () => { closed = true; },
      });
      await wait(() => closed, 'release late browser');
      assert(!contextRequested, 'Cancelled launch must not proceed to page setup');
    });
  } finally {
    mock.restoreAll();
  }
}

// The probe page provides independent viewport coordinates, including frame offsets
// and glyph widths that vary by platform. It never interacts with the recording.
async function measureFixture(browser) {
  const probe = await browser.newPage();
  await probe.goto(origin + '/fixture');
  assert.deepEqual(await browserFramePath(probe.frames().find(frame => frame.parentFrame())), ['#payment']);
  const inside = await probe.frameLocator('#payment').locator('#inside').boundingBox();
  const text = await probe.locator('#copy').evaluate(node => {
    const range = document.createRange();
    const start = node.textContent.indexOf('this');
    range.setStart(node.firstChild, start);
    range.setEnd(node.firstChild, start + 4);
    const { x, y, width, height } = range.getBoundingClientRect();
    return { x, y, width, height };
  });
  await probe.close();
  return { inside, text };
}

const selector = (selector, executionContext, url) => ({ kind: 'selector', selector, executionContext, url });
async function checkMainInspections(inspect, text) {
  const opening = await inspect(selector('a#open[target="_blank"]'));
  assert.equal(opening.status, 'match');
  assert.equal(opening.count, 1);
  assert.deepEqual(opening.rects, [{ x: 10, y: 10, width: 200, height: 40 }]);

  const rows = await inspect(selector('.row'));
  assert.equal(rows.status, 'match');
  assert.equal(rows.count, 2);
  assert.deepEqual(rows.rects, [
    { x: 500, y: 10, width: 400, height: 30 },
    { x: 500, y: 60, width: 400, height: 30 },
  ]);
  for (const [query, status, count] of [
    ['#absent', 'missing', 0], ['a]', 'invalid', 0], ['#below', 'offscreen', 1],
  ]) {
    const result = await inspect(selector(query));
    assert.equal(result.status, status, query);
    assert.equal(result.count, count);
    assert.deepEqual(result.rects, []);
  }
  const stalePage = await inspect(selector('#open', { tab: 'main' }, origin + '/popup'));
  assert.equal(stalePage.status, 'wrong-page');
  assert.deepEqual(stalePage.rects, []);

  const point = await inspect({ kind: 'point', x: 60, y: 25 });
  assert.equal(point.status, 'match');
  assert.equal(point.selector, '#open');
  assert.deepEqual(point.rects, opening.rects);
  const y = text.y + text.height / 2;
  const range = await inspect({ kind: 'range', x: text.x + 1, y, endX: text.x + text.width - 1, endY: y });
  assert.equal(range.status, 'match');
  assert.equal(range.text, 'this');
  assert.equal(range.textRects?.length, 1);
  for (const field of ['x', 'y', 'width', 'height']) {
    assert(Math.abs(range.textRects[0][field] - text[field]) <= 1, 'Highlighted text ' + field);
  }
  // Inspecting an ancestor, the masked node, its child or its text must preserve privacy.
  for (const target of [selector('#details'), selector('#secret'), { kind: 'point', x: 590, y: 75 }]) {
    const masked = await inspect(target);
    assert.equal(masked.status, 'match');
    assert(!masked.text && !masked.textRects?.length, 'Masked element returned text or text geometry');
  }
  const privateRange = await inspect({ kind: 'range', x: 565, y: 75, endX: 799, endY: 75 });
  assert(!privateRange.text && !privateRange.textRects?.length);
}

let ws, browser;
try {
  const user = name => prisma.user.create({ data: {
    email: name + '@recorder-fixture.test', password: 'unused', workspace: 'Recorder',
  } });
  const owner = await user('owner');
  const viewer = await user('viewer');
  const workspace = await prisma.workspace.create({ data: { ownerId: owner.id, name: 'Recorder', slug: 'recorder-fixture' } });
  await prisma.workspaceMember.createMany({ data: [
    { workspaceId: workspace.id, userId: owner.id, role: 'owner' },
    { workspaceId: workspace.id, userId: viewer.id, role: 'viewer' },
  ] });
  assert.equal(await upgradeStatus('invalid-fixture-token'), 401);
  const viewerToken = await createSessionToken(viewer.id, workspace.id);
  assert.equal(await upgradeStatus(viewerToken), 403, 'read-only viewer must not allocate a recorder');
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId: workspace.id, userId: viewer.id } },
    data: { role: 'member' },
  });
  assert.equal(await upgradeStatus(viewerToken), 101, 'legacy member preserves editor recording permission');

  const ownerToken = await createSessionToken(owner.id, workspace.id);
  await checkStartup(ownerToken);
  browser = await chromium.launch({ headless: true });
  const expected = await measureFixture(browser);
  ws = connect(ownerToken);
  const steps = [], errors = [], inspections = new Map();
  let tabs = [], requestId = 0;
  ws.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (message.type === 'inspection') inspections.set(message.requestId, message.result);
    if (message.type === 'step') steps.push(message.step);
    if (message.type === 'contexts') tabs = message.tabs;
    if (message.type === 'error' || message.type === 'recording-error') errors.push(message);
  });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const send = value => ws.send(JSON.stringify(value));
  const inspect = async target => {
    const id = ++requestId;
    const stepCount = steps.length;
    send({ type: 'inspect', requestId: id, target });
    await wait(() => inspections.has(id), 'inspection ' + id + ' ' + target.kind);
    const result = inspections.get(id);
    inspections.delete(id);
    assert.equal(steps.length, stepCount, 'Inspection must not add a step');
    assert(!/private-fixture|never-export-recorder-password/.test(JSON.stringify(result)),
      'Inspection leaked sensitive content');
    return result;
  };

  send({ type: 'start', url: origin + '/http-error' });
  await wait(() => steps.length, 'HTTP error document loaded');
  assert.equal(steps.shift().action, 'navigate', 'An HTTP error response is still a loaded page');
  send({ type: 'start', url: origin + '/fixture' });
  await wait(() => steps.some(step => step.action === 'navigate'), 'initial navigation');
  await checkMainInspections(inspect, expected.text);
  assert.deepEqual(steps.map(step => step.action), ['navigate']);
  assert.deepEqual(tabs.map(tab => tab.name), ['main']);

  send({ type: 'click', x: 60, y: 25 });
  await wait(() => tabs.some(tab => tab.name === 'tab-1' && tab.active), 'popup screen');
  send({ type: 'click', x: 60, y: 25 });
  send({ type: 'type', text: 'popup user' });
  send({ type: 'keydown', key: 'Tab' });
  await wait(() => steps.some(step => step.action === 'input' && step.executionContext?.tab === 'tab-1'), 'popup source context');
  const popupTarget = selector('#login', { tab: 'tab-1' }, origin + '/popup');
  assert.equal((await inspect(popupTarget)).status, 'match');
  assert.equal((await inspect(selector('#open', { tab: 'main' }))).status, 'wrong-tab');
  assert(tabs.some(tab => tab.name === 'tab-1' && tab.active));

  send({ type: 'switch-tab', name: 'main' });
  await wait(() => tabs.some(tab => tab.name === 'main' && tab.active), 'main screen');
  assert.equal((await inspect(popupTarget)).status, 'wrong-tab');
  send({ type: 'click', x: 60, y: 125 });
  send({ type: 'type', text: 'embedded user' });
  send({ type: 'keydown', key: 'Tab' });
  await wait(() => steps.some(step => step.action === 'input' && step.selector === '#inside'), 'iframe input');
  send({ type: 'type', text: 'never-export-recorder-password' });
  send({ type: 'keydown', key: 'Tab' });
  await wait(() => steps.some(step => step.action === 'input' && step.selector === '#password'), 'password placeholder');
  const inside = steps.find(step => step.action === 'input' && step.selector === '#inside');
  assert.deepEqual(inside.executionContext, { tab: 'main', framePath: ['#payment'] });
  assert.equal(inside.url, origin + '/frame');
  const password = steps.find(step => step.action === 'input' && step.selector === '#password');
  assert.equal(password.value, '{{PASSWORD}}');
  assert.equal(password.sensitive, true);
  assert(!JSON.stringify(steps).includes('never-export-recorder-password'));

  const framed = await inspect(selector(inside.selector, inside.executionContext, inside.url));
  assert.equal(framed.status, 'match');
  assert.deepEqual(framed.rects, [expected.inside]);
  const picked = await inspect({ kind: 'point', x: 60, y: 125 });
  assert.equal(picked.selector, '#inside');
  assert.deepEqual(picked.executionContext, inside.executionContext);
  assert.deepEqual(picked.rects, framed.rects);
  assert.equal((await inspect(selector('#inside'))).status, 'missing');
  const wrongFrame = await inspect(selector('#inside', { framePath: ['#open'] }));
  assert.equal(wrongFrame.status, 'unavailable');
  assert.deepEqual(wrongFrame.rects, []);
  assert.equal((await inspect(selector('#password', password.executionContext, password.url))).status, 'match');
  const maskedPassword = await inspect({ kind: 'point', x: 60, y: 175 });
  assert.equal(maskedPassword.selector, '#password');
  assert(!maskedPassword.text && !maskedPassword.textRects?.length);
  assert.deepEqual(errors, []);

  // Replay the exact sequence. Switching before the opener click would time out.
  const page = await browser.newPage();
  const context = createRunnerContext({ targetUrl: origin, vars: { PASSWORD: 'fixture-runtime-password' } });
  for (const step of steps) await executeStep(page, step, context);
  assert.equal(await page.frameLocator('#payment').locator('#inside').inputValue(), 'embedded user');
  closeBrowserJourney(context);
  send({ type: 'stop' });
  await new Promise(resolve => ws.once('close', resolve));
  ws = undefined;
  console.log('Browser recorder passed. Verified startup failures, cleanup, permissions, live inspection, tab and frame contexts, secret masking and exact replay in Chromium.');
} finally {
  ws?.terminate();
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await prisma.$disconnect();
  await rm(directory, { recursive: true, force: true });
}
