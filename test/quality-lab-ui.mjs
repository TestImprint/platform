import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,readFile,rm } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn,spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
const directory=await mkdtemp(join(tmpdir(),'testimprint-quality-ui-')),db=join(directory,'test.db');await writeFile(db,'');Object.assign(process.env,{DATABASE_URL:'file:'+db,AUTH_SECRET:'quality-ui-auth-at-least32-character-secret',ENVIRONMENT_SECRET_KEY:'quality-ui-encrypt-at-least32-character-secret',NODE_ENV:'test',RUN_QUEUE_WORKER_DISABLED:'1',QUALITY_LAB_WORKER_DISABLED:'1',ALLOW_PRIVATE_TESTING_SERVICES:'1'});const migrate=spawnSync(process.execPath,[resolve('node_modules/prisma/build/index.js'),'migrate','deploy'],{env:process.env,encoding:'utf8'});assert.equal(migrate.status,0,migrate.stderr);
const {prisma}=await import('../src/server/db.ts'),{createSessionToken}=await import('../src/server/auth.ts'),{createServiceContract}=await import('../src/server/testing-services.ts'),{runQualityLabJob}=await import('../src/server/quality-lab.ts');
const fixture=createServer(async(req,res)=>{let text='';for await(const chunk of req)text+=chunk;if(req.url==='/api'){let value;try{value=JSON.parse(text)}catch{}res.writeHead(value&&typeof value.n==='number'?(value.n>=3?500:200):400,{'Content-Type':'application/json'});res.end('{"ok":true}');}else{res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><html lang="en-US" dir="ltr"><body><h1>Localized fixture</h1><p id="price">$12.50</p></body></html>');}});await new Promise(r=>fixture.listen(0,'127.0.0.1',r));const target='http://127.0.0.1:'+fixture.address().port;
const reservation=createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+reservation.address().port;await new Promise(r=>reservation.close(r));
const child=spawn(process.execPath,['--import','tsx','src/server/start.ts'],{env:{...process.env,NODE_ENV:'production',PORT:new URL(origin).port,PUBLIC_APP_URL:origin,SUITE_SCHEDULER_DISABLED:'1',HEALTH_TICK_DISABLED:'1',ARTIFACT_RETENTION_DISABLED:'1',SCREENSHOT_DIR:join(directory,'screenshots'),SNAPSHOT_DIR:join(directory,'snapshots'),MOBILE_APP_DIR:join(directory,'apps'),ANTHROPIC_API_KEY:'',OTEL_EXPORTER_OTLP_ENDPOINT:'',REDIS_URL:''},stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',v=>{logs+=v});child.stderr.on('data',v=>{logs+=v});const exited=new Promise(r=>child.once('exit',r));let browser;
try{for(let i=0;;i++){try{if((await fetch(origin+'/readyz')).ok)break;}catch{}if(i>300||child.exitCode!==null)throw Error(logs);await new Promise(r=>setTimeout(r,100));}
const user=await prisma.user.create({data:{email:'owner@quality-ui.test',password:'unused',workspace:'Quality UI',name:'Quality QA'}}),workspace=await prisma.workspace.create({data:{name:'Quality UI',slug:'quality-ui',ownerId:user.id}});await prisma.workspaceMember.create({data:{workspaceId:workspace.id,userId:user.id,role:'owner'}});const auth=await createSessionToken(user.id,workspace.id);
await createServiceContract(workspace.id,user.id,{name:'UI fuzz contract',service:'UI',consumer:'QA',versionLabel:'v1',document:{openapi:'3.0.3',info:{title:'fixture',version:'1'},paths:{'/api':{post:{requestBody:{content:{'application/json':{schema:{type:'object',properties:{n:{type:'integer',minimum:0,maximum:5}},required:['n'],additionalProperties:false}}}},responses:{200:{description:'ok'}}}}}}});
browser=await chromium.launch();const context=await browser.newContext({viewport:{width:1440,height:1000}});await context.addCookies([{name:'session',value:auth,url:origin}]);const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(origin+'/dashboard/platform?tab=quality');await page.getByRole('heading',{name:'Test the assumptions.',exact:true}).waitFor();const tablist=page.getByRole('tablist',{name:'Advanced quality tools',exact:true});
async function tab(name){await tablist.getByRole('tab',{name:new RegExp('^'+name)}).click();}async function postClick(name,path){const response=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/quality-lab'+path);await page.getByRole('button',{name,exact:true}).click();const r=await response;assert.equal(r.status(),201,await r.text());return r.json();}
await tab('Pairwise matrices');const matrix=await postClick('Generate constrained matrix','/pairwise');assert(matrix.data.result.complete);await page.getByText('Compatibility pairs',{exact:true}).waitFor();await page.getByText('Inspect measurements and reproduction',{exact:true}).click();await page.getByRole('button',{name:'Copy dataset rows',exact:true}).waitFor();
await tab('Source coverage');await page.getByLabel('Coverage report file',{exact:true}).setInputFiles({name:'coverage.info',mimeType:'text/plain',buffer:Buffer.from('SF:src/cart.ts\nDA:1,1\nDA:2,0\nend_of_record')});await page.waitForFunction(()=>document.querySelector('textarea[aria-label="Coverage content"]')?.value.includes('src/cart.ts'));const coverage=await postClick('Import source evidence','/coverage/import');assert.equal(coverage.data.result.linePercent,50);await page.getByText('gate failed',{exact:true}).waitFor();
await tab('Mutation testing');const mutant=await postClick('Execute fixture mutations','/jobs');await runQualityLabJob(mutant.id);await page.getByRole('heading',{name:'Local fixture: clamp',exact:true}).waitFor();await page.getByText('gate passed',{exact:true}).waitFor();
await tab('Security scans');await page.getByLabel('ZAP report JSON',{exact:true}).fill(JSON.stringify({site:[{alerts:[{pluginid:'10020',name:'Missing framing protection',riskcode:'2',instances:[{uri:'https://example.test/'}]}]}]}));const scan=await postClick('Import security findings','/security/import');assert.equal(scan.data.result.gate.passed,false);
const baselineButton=page.getByRole('button',{name:'Run ZAP baseline',exact:true}),activeButton=page.getByRole('button',{name:'Run active ZAP scan',exact:true});
assert.equal(await baselineButton.isDisabled(),true);
assert.equal(await activeButton.isDisabled(),true);
let overviewWorkspace;
const activeOverview=async route=>{
  overviewWorkspace=route.request().headers()['x-workspace'];
  const response=await route.fetch();
  if(!response.ok())return route.fulfill({response});
  const data=await response.json();
  data.capabilities.zapActive.configured=true;
  await route.fulfill({response,json:data});
};
const overviewMatcher=url=>url.pathname==='/api/quality-lab'&&url.search==='';
const jobsMatcher=url=>url.pathname==='/api/quality-lab/jobs';
await page.route(overviewMatcher,activeOverview);
let activeSubmission, submissionWorkspace;
const captureActive=route=>{
  activeSubmission=route.request().postDataJSON();
  submissionWorkspace=route.request().headers()['x-workspace'];
  return route.fulfill({status:409,json:{error:'Workspace changed. Reopen this page.'}});
};
await page.route(jobsMatcher,captureActive);
await page.reload();await tab('Security scans');
assert.equal(await baselineButton.isDisabled(),true,'Active capability must not enable passive baseline.');
assert.equal(await activeButton.isDisabled(),true);
await page.getByLabel('Active scan target origin root URL',{exact:true}).fill(target);
await page.getByLabel('I am authorized to test this administrator-allowlisted target.',{exact:true}).check();
assert.equal(await activeButton.isDisabled(),true,'Active payload acknowledgement is separate from target authorization.');
await page.getByLabel('I understand this active scan sends attack payloads and may change data in my isolated staging environment.',{exact:true}).check();
assert.equal(await activeButton.isDisabled(),false);
const baselineConsent=page.getByLabel('I authorize scanning this administrator-allowlisted target.',{exact:true});
await page.getByLabel('Security target URL',{exact:true}).fill(target);
await baselineConsent.check();
await page.getByLabel('Security target URL',{exact:true}).fill(target+'/changed');
assert.equal(await baselineConsent.isChecked(),false);
await page.getByLabel('Active scan target origin root URL',{exact:true}).fill(origin);
assert.equal(await activeButton.isDisabled(),true,'Changing the target must clear both approvals.');
await page.getByLabel('I am authorized to test this administrator-allowlisted target.',{exact:true}).check();
await page.getByLabel('I understand this active scan sends attack payloads and may change data in my isolated staging environment.',{exact:true}).check();
// Simulate a switch in another tab while this workspace's form is open. Intercept every job.
const other=await prisma.workspace.create({data:{name:'Second workspace',slug:'second-quality-ui',ownerId:user.id,
  members:{create:{userId:user.id,role:'owner'}}}});
await context.addCookies([{name:'session',value:await createSessionToken(user.id,other.id),url:origin}]);
await activeButton.click();
await page.getByText('Workspace changed. Reopen this page.',{exact:true}).waitFor();
assert.equal(overviewWorkspace,workspace.id);
assert.equal(submissionWorkspace,workspace.id);
assert.equal(activeSubmission.kind,'zap-active');
assert.deepEqual(activeSubmission.input,{targetUrl:origin,maximumRisk:1,authorized:true,activeAuthorized:true});
const editor=await prisma.user.create({data:{email:'editor@quality-ui.test',password:'unused',workspace:'Quality UI'}});await prisma.workspaceMember.create({data:{workspaceId:workspace.id,userId:editor.id,role:'editor'}});const editorAuth=await createSessionToken(editor.id,workspace.id);
await context.addCookies([{name:'session',value:editorAuth,url:origin}]);await page.reload();await tab('Security scans');
await page.getByLabel('Active scan target origin root URL',{exact:true}).fill(target);
await page.getByLabel('I am authorized to test this administrator-allowlisted target.',{exact:true}).check();
await page.getByLabel('I understand this active scan sends attack payloads and may change data in my isolated staging environment.',{exact:true}).check();
assert.equal(await activeButton.isDisabled(),true,'Editor cannot submit active scans even with UI approvals.');
await context.addCookies([{name:'session',value:auth,url:origin}]);
await page.unroute(overviewMatcher,activeOverview);
await page.unroute(jobsMatcher,captureActive);
await page.reload();
await tab('API properties');await page.getByLabel('Immutable contract version',{exact:true}).selectOption({label:'UI fuzz contract · v1'});await page.getByLabel('Contract operation path',{exact:true}).fill('/api');await page.getByLabel('Fuzz target URL',{exact:true}).fill(target);await page.getByLabel('Generated cases',{exact:true}).fill('2');await page.getByLabel('I authorize mutating requests against this test target.',{exact:true}).check();const fuzz=await postClick('Run API properties','/jobs');await runQualityLabJob(fuzz.id);const fuzzRecord=await prisma.labRecord.findUniqueOrThrow({where:{id:fuzz.id}});assert.equal(JSON.parse(fuzzRecord.data).result.gate.passed,true);await page.getByLabel('Fuzz job name',{exact:true}).fill('Boundary counterexample');await page.getByLabel('Generated cases',{exact:true}).fill('6');const badFuzz=await postClick('Run API properties','/jobs');await runQualityLabJob(badFuzz.id);assert.equal(JSON.parse((await prisma.labRecord.findUniqueOrThrow({where:{id:badFuzz.id}})).data).result.gate.passed,false);await page.getByRole('button',{name:'Reproduce first counterexample',exact:true}).waitFor();const replay=await postClick('Reproduce first counterexample','/jobs/'+badFuzz.id+'/reproduce');await runQualityLabJob(replay.id);assert.equal(JSON.parse((await prisma.labRecord.findUniqueOrThrow({where:{id:replay.id}})).data).result.generated,1);
await tab('Localization');await page.getByLabel('Localization target URL',{exact:true}).fill(target);await page.getByLabel('Locales (comma separated)',{exact:true}).fill('en-US');await page.getByLabel('Untranslated literals (one per line)',{exact:true}).fill('');const locale=await postClick('Audit localization','/jobs');await runQualityLabJob(locale.id);assert.equal(JSON.parse((await prisma.labRecord.findUniqueOrThrow({where:{id:locale.id}})).data).result.gate.passed,true);
await tab('Upgrade & rollback');await page.getByLabel('Upgrade target URL',{exact:true}).fill(target);assert.equal(await page.getByRole('button',{name:'Execute upgrade & rollback',exact:true}).isDisabled(),true);assert((await page.getByLabel('Ordered version adapters and verifications JSON',{exact:true}).inputValue()).includes('v2'));
const screenshots=process.env.UI_SCREENSHOT_DIR||join(directory,'review');await mkdir(screenshots,{recursive:true});
for(const width of [1440,390]){await page.setViewportSize({width,height:width===390?844:1000});for(const name of ['API properties','Mutation testing','Source coverage','Pairwise matrices','Localization','Upgrade & rollback','Security scans']){await tab(name);const overflow=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,offenders:[...document.querySelectorAll('main *')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.right>innerWidth+3}).slice(0,15).map(e=>({tag:e.tagName,cls:e.className,text:e.textContent.slice(0,100),right:e.getBoundingClientRect().right,width:e.getBoundingClientRect().width}))}));if(overflow.scroll>width+2)await page.screenshot({path:join(screenshots,'overflow-'+width+'.png'),fullPage:true});assert(overflow.scroll<=width+2,'page overflow at '+width+' '+name+' '+JSON.stringify(overflow));await page.getByRole('heading',{name:'Test the assumptions.',exact:true}).scrollIntoViewIfNeeded();const filename=join(screenshots,'quality-'+name.toLowerCase().replace(/[^a-z]+/g,'-')+'-'+width+'.png');await page.screenshot({path:filename,fullPage:true});const image=PNG.sync.read(await readFile(filename)),colors=new Set();for(let i=0;i<image.data.length;i+=116)colors.add(image.data[i]+','+image.data[i+1]+','+image.data[i+2]);assert(colors.size>40,'insufficient painted interface content');}}
assert.deepEqual(errors,[]);console.log('Quality Lab production UI passed: seven real API tool tabs, constrained matrix, coverage file import, actual fixture mutants/fuzz/localization, security import, upgrade authorization, desktop/390px overflow and painted screenshots.');
}finally{await browser?.close();child.kill('SIGTERM');const kill=setTimeout(()=>child.kill('SIGKILL'),5000);await exited;clearTimeout(kill);fixture.closeAllConnections();await new Promise(r=>fixture.close(r));await prisma.$disconnect();await rm(directory,{recursive:true,force:true});}
