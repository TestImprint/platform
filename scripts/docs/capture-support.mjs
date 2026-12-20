import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';

const root = resolve(import.meta.dirname, '../..');
export const imageDirectory = join(root, 'public/docs/images');

/** Each command runs in its own process; neither the developer DB nor its credentials are used. */
export async function createCaptureApp({ key }) {
  const directory = await mkdtemp(join(tmpdir(), `testimprint-docs-${key}-`));
  const reservation = createServer(); await new Promise(done => reservation.listen(0, '127.0.0.1', done));
  const port = reservation.address().port; await new Promise(done => reservation.close(done));
  const origin = `http://127.0.0.1:${port}`, db = join(directory, 'demo.db'); await writeFile(db, '');
  const original = process.env;
  const runtime = Object.fromEntries(['PATH','SYSTEMROOT','WINDIR','TEMP','TMP','TMPDIR','LANG','LC_ALL','TZ','PLAYWRIGHT_BROWSERS_PATH'].filter(key => original[key] !== undefined).map(key => [key, original[key]]));
  Object.assign(runtime, {
    DATABASE_URL: `file:${db}`, AUTH_SECRET: 'documentation-demo-authentication-at-least32-characters',
    ENVIRONMENT_SECRET_KEY: 'documentation-demo-encryption-at-least32-characters',
    NODE_ENV: 'test', TESTIMPRINT_ISOLATED_RUNNER: '1', DOTENV_CONFIG_PATH: process.platform === 'win32' ? 'NUL' : '/dev/null', DOTENV_CONFIG_QUIET: 'true',
    PORT: String(port), PUBLIC_APP_URL: origin, RUN_QUEUE_WORKER_DISABLED: '1', QUALITY_LAB_WORKER_DISABLED: '1', DATA_STREAM_WORKER_DISABLED: '1',
    SUITE_SCHEDULER_DISABLED: '1', HEALTH_TICK_DISABLED: '1', ARTIFACT_RETENTION_DISABLED: '1', ARTIFACT_STORAGE_PROVIDER: 'local',
    SCREENSHOT_DIR: join(directory, 'screenshots'), SNAPSHOT_DIR: join(directory, 'snapshots'), MOBILE_APP_DIR: join(directory, 'apps'),
    REDIS_URL: '', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', OTEL_EXPORTER_OTLP_ENDPOINT: '', OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: '',
    ALLOW_PRIVATE_API_TARGETS: '1', ALLOW_PRIVATE_TESTING_SERVICES: '1', ALLOW_PRIVATE_DATA_TARGETS: '1',
  });
  for (const key of Object.keys(process.env)) if (!(key in runtime)) delete process.env[key];
  Object.assign(process.env, runtime);
  await import('../../src/server/platform-runner-bootstrap.mjs');
  const migrate = spawnSync(process.execPath, [join(root,'node_modules/prisma/build/index.js'), 'migrate', 'deploy'], { cwd: root, env: runtime, encoding: 'utf8', timeout: 60000 });
  assert.equal(migrate.status, 0, migrate.stderr || migrate.stdout);
  const { prisma } = await import('../../src/server/db.ts'), { createSessionToken } = await import('../../src/server/auth.ts');
  const user = await prisma.user.create({ data: { email: 'reviewer@testimprint.example', password: 'unused-demo-hash', workspace: 'Documentation demo', name: 'Demo reviewer' } });
  const workspace = await prisma.workspace.create({ data: { name: 'Documentation demo', slug: `docs-${key}`, ownerId: user.id } });
  await prisma.workspaceMember.create({ data: { workspaceId: workspace.id, userId: user.id, role: 'owner' } });
  await prisma.qualityPolicy.create({ data: { workspaceId: workspace.id, retryLimit: 0, requireVisualApproval: false } });
  const token = await createSessionToken(user.id, workspace.id);
  const child = spawn(process.execPath, ['--import', join(root,'src/server/platform-runner-bootstrap.mjs'), '--import', 'tsx', 'src/server/start.ts'], { cwd: root, env: { ...runtime, NODE_ENV: 'production' }, stdio: ['ignore','pipe','pipe'] });
  let logs = '', browser;
  child.stdout.on('data', value => { logs += value; }); child.stderr.on('data', value => { logs += value; });
  const exited = new Promise(done => child.once('exit', done));
  const cleanup = async () => { await browser?.close(); child.kill('SIGTERM'); const timer = setTimeout(() => child.kill('SIGKILL'), 5000); await exited; clearTimeout(timer); await prisma.$disconnect(); await rm(directory, { recursive: true, force: true }); };
  try {
    const deadline = Date.now() + 60000;
    while (true) { try { if ((await fetch(`${origin}/readyz`)).ok) break; } catch {} if (Date.now() > deadline || child.exitCode !== null) throw Error(`Demo server failed: ${logs.slice(-3000)}`); await new Promise(done => setTimeout(done, 100)); }
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1200, height: 1000 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await context.addCookies([{ name: 'session', value: token, url: origin }]);
    const page = await context.newPage(); page.setDefaultTimeout(20000);
    const request = (path, method = 'GET', body) => fetch(origin + (path.startsWith('/') ? path : `/api/${path}`), { method, headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { directory, prisma, origin, user, workspace, token, browser, context, page, request, cleanup };
  } catch (error) { await cleanup(); throw error; }
}

/** Add numbered overlays to the DOM, then take an unaltered native browser screenshot. */
export async function captureGuide(page, { file, target, callouts = [] }) {
  if (!/^[a-z0-9-]+\.png$/.test(file)) throw Error('Use a simple public screenshot filename.');
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all(Array.from(document.images).filter(image => image.complete).map(image => image.decode().catch(() => {}))); });
  if (target) await target.scrollIntoViewIfNeeded();
  const bounds = target ? await target.boundingBox() : { x: 0, y: 0, ...page.viewportSize() };
  if (!bounds) throw Error(`Screenshot target is not visible: ${file}`);
  const labels = [];
  for (const callout of callouts) {
    const box = await callout.locator.first().boundingBox();
    if (!box) throw Error(`Callout ${callout.number} has no visible control in ${file}`);
    const position = callout.position || 'top-left', offset = callout.offset || [0,0];
    const x = position.endsWith('right') ? box.x + box.width - 14 : box.x - 14;
    const y = position.startsWith('bottom') ? box.y + box.height - 14 : box.y - 14;
    labels.push({ number: callout.number, x: Math.max(bounds.x + 3, Math.min(bounds.x + bounds.width - 33, x + offset[0])), y: Math.max(bounds.y + 3, Math.min(bounds.y + bounds.height - 33, y + offset[1])) });
  }
  await page.evaluate(labels => {
    for (const label of labels) {
      const badge = document.createElement('div'); badge.dataset.docsCallout = 'true'; badge.setAttribute('aria-hidden','true'); badge.textContent = String(label.number);
      Object.assign(badge.style, { position:'fixed',left:`${label.x}px`,top:`${label.y}px`,width:'30px',height:'30px',display:'grid',placeItems:'center',borderRadius:'50%',background:'#e4fbff',color:'#062a36',border:'2px solid #06c8e6',font:'700 14px ui-sans-serif, sans-serif',boxShadow:'0 0 0 3px #07111de6,0 3px 12px #0008',zIndex:'2147483647',pointerEvents:'none' }); (document.querySelector('dialog:modal') || document.body).append(badge);
    }
  }, labels);
  await mkdir(imageDirectory, { recursive:true });
  const path = join(imageDirectory,file);
  try { if (target) await target.screenshot({ path, animations:'disabled', caret:'hide' }); else await page.screenshot({ path, animations:'disabled', caret:'hide' }); }
  finally { await page.evaluate(() => document.querySelectorAll('[data-docs-callout]').forEach(node => node.remove())); }
  const bytes = await readFile(path), png = PNG.sync.read(bytes);
  const manifestPath = join(imageDirectory,'manifest.json'), lock = `${manifestPath}.lock`, deadline = Date.now() + 10000;
  while (true) { try { await mkdir(lock); break; } catch (error) { if (error.code !== 'EEXIST' || Date.now() > deadline) throw error; await new Promise(done => setTimeout(done, 30)); } }
  try {
    let manifest = { schemaVersion:1, assets:{} };
    try { manifest = JSON.parse(await readFile(manifestPath,'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    manifest.assets[file] = { capturedAt: new Date().toISOString(), sourceRoute: new URL(page.url()).pathname.replace(/\/c[a-z0-9]{20,}/g,'/:id'), viewport:page.viewportSize(), width:png.width, height:png.height, callouts:labels.map(label => label.number), sha256:createHash('sha256').update(bytes).digest('hex'), data:'isolated documentation demo' };
    const temporary = `${manifestPath}.${process.pid}.tmp`; await writeFile(temporary,JSON.stringify(manifest,null,2)+'\n'); await rename(temporary,manifestPath);
  } finally { await rm(lock,{recursive:true,force:true}); }
  console.log(`Captured ${file}: ${png.width} × ${png.height}, ${labels.length} callouts.`);
}
