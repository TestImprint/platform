import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createCaptureApp, captureGuide } from './capture-support.mjs';

// This command seeds only the shared helper's disposable workspace. Import and
// generation use the actual UI/API; no captured journey or cloud provider runs.
const demo = await createCaptureApp({ key: 'reporting' });
const root = resolve(import.meta.dirname, '../..');
const sampleXml = `<testsuite name="Demo checkout" tests="3" failures="1" skipped="1">
  <testcase classname="CheckoutTest" name="opens checkout" time="0.12" />
  <testcase classname="CheckoutTest" name="submits order" time="0.25">
    <failure message="Demo: confirmation did not appear" />
  </testcase>
  <testcase classname="CheckoutTest" name="saved card">
    <skipped message="Demo: sandbox card not configured" />
  </testcase>
</testsuite>`;
async function visibleCallouts(page, target, controls) {
  await target.scrollIntoViewIfNeeded();
  const viewport = page.viewportSize(), bounds = await target.boundingBox();
  assert(bounds && bounds.y >= 0 && bounds.x >= 0 && bounds.y + bounds.height <= viewport.height + 1, 'The complete screenshot target must fit the capture viewport.');
  for (const control of controls) { const box = await control.boundingBox(); assert(box && box.y >= 0 && box.y + box.height <= viewport.height + 1, 'Numbered controls must be visible before the native screenshot.'); }
}
async function screenshotBlock(file, key, beforeHeading, content) {
  const markdown = await readFile(resolve(root, file), 'utf8');
  const start = `<!-- docs-screenshot:${key} -->`, end = `<!-- /docs-screenshot:${key} -->`, block = `${start}\n${content}\n${end}\n\n`;
  if (markdown.includes(start)) { const first = markdown.indexOf(start), last = markdown.indexOf(end, first); assert(last >= first, `Missing screenshot block end in ${file}`); await writeFile(resolve(root, file), markdown.slice(0, first) + block.trimEnd() + markdown.slice(last + end.length)); }
  else { assert(markdown.includes(beforeHeading), `Screenshot insertion point missing in ${file}`); await writeFile(resolve(root, file), markdown.replace(beforeHeading, block + beforeHeading)); }
}
try {
  const { page, prisma, origin, workspace, user } = demo;
  await page.setViewportSize({ width: 1440, height: 1550 });
  await page.goto(`${origin}/dashboard/settings?tab=reporters`);
  const panel = page.getByTestId('reporter-integration'), form = panel.locator('form');
  await panel.getByRole('heading', { name: 'Pest, PHPUnit & JUnit reporting', exact: true }).waitFor();
  await form.getByLabel('Report framework', { exact: true }).selectOption('pest');
  await form.getByLabel('Suite name (optional)', { exact: true }).fill('Demo checkout report');
  await form.getByLabel('Report environment', { exact: true }).fill('docs-preview');
  await form.getByLabel('Report ID (optional)', { exact: true }).fill('demo-checkout-ci-001');
  await form.getByLabel('JUnit XML content', { exact: true }).fill(sampleXml);
  const importResponse = page.waitForResponse(response => response.url().endsWith('/api/import/junit') && response.request().method() === 'POST');
  await form.getByRole('button', { name: 'Import report', exact: true }).click();
  const importedResponse = await importResponse; assert.equal(importedResponse.status(), 201, await importedResponse.text());
  const imported = await importedResponse.json(); assert.equal(imported.imported, 3); assert.deepEqual(imported.runs.map(run => run.status).sort(), ['failed', 'passed', 'skipped']);
  await form.getByText('3 results imported', { exact: true }).waitFor();
  const producer = form.getByLabel('Report framework', { exact: true }), xml = form.getByLabel('JUnit XML content', { exact: true }), importButton = form.getByRole('button', { name: 'Import report', exact: true }), outcomes = form.getByRole('status');
  await visibleCallouts(page, form, [producer, xml, importButton, outcomes]);
  await captureGuide(page, { file: 'reporter-import.png', target: form, callouts: [
    { number: 1, locator: producer, position: 'top-right', offset: [-6, -9] },
    { number: 2, locator: xml, position: 'top-right', offset: [-6, -9] },
    { number: 3, locator: importButton, position: 'bottom-left', offset: [-8, -3] },
    { number: 4, locator: outcomes, position: 'top-right', offset: [-10, 2] },
  ] });
  const reportDate = new Date().toISOString().slice(0, 10);

  await prisma.qualityPolicy.update({ where: { workspaceId: workspace.id }, data: { retryLimit: 1, requireVisualApproval: true } });
  const step = (id, action, extra = {}) => ({ id, action, selector: '', tag_name: '', timestamp: 0, source: 'documentation demo', url: 'https://shop.example.test/checkout', ...extra });
  const flow = await prisma.flow.create({ data: { workspaceId: workspace.id, userId: user.id, name: 'Demo checkout', source: 'web', stepCount: 3, steps: JSON.stringify([
    step('open-checkout', 'navigate', { value: 'https://shop.example.test/checkout' }),
    step('choose-delivery', 'click', { selector: '#standard-delivery', tag_name: 'button' }),
    step('verify-order-total', 'assert', { selector: '[data-testid="order-total"]', tag_name: 'div', assertion_type: 'text_contains', value: '$42.00' }),
  ]) } });
  await page.setViewportSize({ width: 1080, height: 1750 });
  await page.goto(`${origin}/dashboard/flows/${flow.id}`);
  await page.getByRole('button', { name: 'Export automation', exact: false }).click();
  const dialog = page.getByRole('dialog', { name: 'Export automation', exact: true }); await dialog.waitFor();
  await dialog.getByLabel('Project type', { exact: true }).selectOption('playwright-ts');
  await dialog.getByLabel('Browser', { exact: true }).selectOption('chromium');
  await dialog.getByLabel('Target URL (optional)', { exact: true }).fill('https://shop.example.test');
  const preview = async () => { const pending = page.waitForResponse(response => response.url().endsWith(`/api/automation/flows/${flow.id}/preview`) && response.request().method() === 'POST'); await dialog.getByRole('button', { name: 'Generate project preview', exact: true }).click(); const response = await pending; assert.equal(response.status(), 200, await response.text()); return response.json(); };
  const strict = await preview(); assert.equal(strict.canExport, false); assert(strict.issues.some(issue => issue.code === 'PLATFORM_POLICIES'));
  await dialog.getByRole('checkbox', { name: 'Export actions and assertions only', exact: true }).check();
  const generated = await preview(); assert.equal(generated.canExport, true, JSON.stringify(generated.issues)); assert(generated.generationId); assert(generated.files.some(file => file.path === 'testimprint-flow.json'));
  await dialog.getByRole('button', { name: 'testimprint-flow.json', exact: true }).click();
  const editor = dialog.getByLabel('File content: testimprint-flow.json', { exact: true }); assert((await editor.inputValue()).includes('open-checkout'));
  await dialog.getByText('Ready for review and download', { exact: true }).waitFor();
  const framework = dialog.getByLabel('Framework', { exact: true }), policy = dialog.getByRole('checkbox', { name: 'Export actions and assertions only', exact: true }).locator('xpath=..'), download = dialog.getByRole('button', { name: 'Download project ZIP', exact: true });
  assert.equal(await download.isDisabled(), false);
  const height = await dialog.evaluate(element => element.scrollHeight);
  if (height > page.viewportSize().height * 0.94) await page.setViewportSize({ width: 1080, height: Math.ceil(height / 0.94) + 80 });
  await dialog.evaluate(element => { element.scrollTop = 0; });
  await visibleCallouts(page, dialog, [framework, policy, editor, download]);
  await captureGuide(page, { file: 'automation-export.png', target: dialog, callouts: [
    { number: 1, locator: framework, position: 'top-right', offset: [-6, -9] },
    { number: 2, locator: policy, position: 'top-right', offset: [-10, 1] },
    { number: 3, locator: editor, position: 'top-right', offset: [-6, -9] },
    { number: 4, locator: download, position: 'top-right', offset: [-6, -9] },
  ] });
  const exportDate = new Date().toISOString().slice(0, 10);
  assert.equal(await prisma.importedReport.count({ where: { workspaceId: workspace.id } }), 1);
  assert.equal(await prisma.run.count({ where: { workspaceId: workspace.id, importedReportId: null } }), 0, 'No application journey was executed for these documentation images.');
  await screenshotBlock('docs/junit-reporting.md', 'reporter-import', '## Import from the CLI', `## Import from Settings\n\n![Reporters import form showing Pest XML and fictional passed, failed and skipped results](/docs/images/reporter-import.png "Documentation demo captured ${reportDate}. 1 choose the report producer; 2 paste JUnit XML; 3 import the report; 4 review the preserved passed, failed and skipped outcomes. All records are fictional.")\n\nOpen **Settings → Reporters**, choose the framework that produced the report, and upload or paste its XML. Use a new report ID for each fresh CI execution; retries of the same upload retain that ID.`);
  await screenshotBlock('docs/automation-codegen.md', 'automation-export', '| Target | Runtime | Included project |', `## Review an export in the app\n\n![Automation export dialog showing runtime options, explicit action-only mode, generated checkout steps and the ZIP download](/docs/images/automation-export.png "Documentation demo captured ${exportDate}. 1 choose the framework and runtime; 2 explicitly choose action-only export; 3 review the generated files and frozen steps; 4 download the reviewed project ZIP. This preview uses a fictional checkout flow and does not execute it.")\n\nReview the compatibility result before downloading. The checked action-only option is deliberate in this example; imported results still face the frozen TestImprint quality policy. Read the generated README, manifest and environment example before running the project.\n\n## Available targets`);
  console.log('Captured reporter-import.png and automation-export.png from actual demo import/generation; guide captions updated.');
} finally { await demo.cleanup(); }
