import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const dir = await mkdtemp(join(tmpdir(), 'testimprint-reporter-api-'));
Object.assign(process.env, { DATABASE_URL:`file:${join(dir,'test.db')}?socket_timeout=2`, REDIS_URL:'', AUTH_SECRET:'report-api-auth-secret-at-least-thirty-two', ENVIRONMENT_SECRET_KEY:'report-api-encryption-at-least-thirty-two', NODE_ENV:'test', RUN_QUEUE_WORKER_DISABLED:'1' });
await writeFile(join(dir,'test.db'),'');
const migrated=spawnSync(process.execPath,[resolve('node_modules/prisma/build/index.js'),'migrate','deploy'],{env:process.env,encoding:'utf8'}); assert.equal(migrated.status,0,migrated.stderr||migrated.stdout);
const { prisma, disconnectDatabase }=await import('../src/server/db.ts'), { app }=await import('../src/server/app.ts'), { createSessionToken }=await import('../src/server/auth.ts'), { parseJUnitXml }=await import('../src/lib/reports/index.ts');
const { reportTransaction, reserveSnapshotBytes } = await import('../src/server/report-store.ts');
const { readiness } = await import('../src/server/observability.ts');
const { acknowledgeRunDataAction, encodeManagedValue } = await import('../src/server/managed-data.ts');

async function checkImportAvailability(workspaceId, otherWorkspaceId, userId) {
  const maxBytes = 128 * 1024 * 1024;
  assert.equal(reserveSnapshotBytes(maxBytes - 4, 'a', '€'), maxBytes);
  assert.throws(() => reserveSnapshotBytes(maxBytes - 3, 'a', '€'),
    error => error.status === 413 && /smaller batches/.test(error.message));
  const pending = { workspaceId, name: 'Uncommitted', kind: 'import-fixture' };
  const entered = Promise.withResolvers(), finish = Promise.withResolvers();
  const writing = reportTransaction(async tx => {
    // Exceed the default page cache so this exercises SQLite's reader lock too.
    await tx.labRecord.create({ data: { ...pending, data: 'x'.repeat(3 * 1024 * 1024) } });
    entered.resolve();
    await finish.promise;
  });
  let timer;
  try {
    await Promise.race([entered.promise, writing]);
    const [health, visible] = await Promise.race([
      Promise.all([readiness(), prisma.labRecord.count({ where: pending })]),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Readiness queued behind import')), 1500); }),
    ]);
    assert(health.ready);
    assert.equal(visible, 0);
  } finally {
    clearTimeout(timer);
    finish.resolve();
    await writing;
  }
  assert.equal(await prisma.labRecord.count({ where: pending }), 1);

  // A worker in a different workspace must be able to renew even if an
  // unrelated report stops making progress. The entire import must roll back.
  const lease = await prisma.labRecord.create({ data: { workspaceId: otherWorkspaceId,
    name: 'Heartbeat', kind: 'lease-fixture', status: 'running', expiresAt: new Date(Date.now() + 45_000) } });
  const started = Promise.withResolvers(), complete = Promise.withResolvers();
  const first = reportTransaction(async () => {
    started.resolve();
    await complete.promise;
  });
  await Promise.race([started.promise, first]);
  const { createRuntimePrismaClient, sqliteRuntimeUrl } = await import('../src/server/platform-runner-env.ts');
  assert.equal(sqliteRuntimeUrl('file:test.db?connection_limit=3&socket_timeout=8', true), 'file:test.db?connection_limit=1&socket_timeout=8');
  const worker = createRuntimePrismaClient();
  try {
    await worker.$connect();
    const next = reportTransaction(tx => tx.labRecord.findUniqueOrThrow({ where: { id: lease.id } }));
    const heartbeat = client => client.labRecord.update({ where: { id: lease.id }, data: { version: { increment: 1 } } });
    const concurrent = Promise.all([first, next, heartbeat(prisma), heartbeat(worker)]);
    // Let Prisma enqueue the renewals while the first import owns the writer.
    await new Promise(resolve => setImmediate(resolve));
    complete.resolve();
    const [, observed] = await concurrent;
    assert.equal(observed.version, lease.version + 2, 'The second import jumped ahead of a pending heartbeat');
  } finally {
    complete.resolve();
    await worker.$disconnect();
  }

  async function checkWriteDuringImport(write) {
    const acquired = Promise.withResolvers(), release = Promise.withResolvers();
    const stalled = reportTransaction(async tx => {
      await tx.labRecord.deleteMany({ where: pending });
      acquired.resolve();
      await release.promise;
    });
    try {
      await Promise.race([acquired.promise, stalled]);
      await write();
    } finally {
      release.resolve();
      await assert.rejects(stalled, error => error.status === 503 && /same ID/.test(error.message));
    }
    assert.equal(await prisma.labRecord.count({ where: pending }), 1);
  }
  await checkWriteDuringImport(async () => {
    const renewed = await prisma.labRecord.updateMany({ where: { id: lease.id, expiresAt: { gt: new Date() } },
      data: { expiresAt: new Date(Date.now() + 60_000) } });
    assert.equal(renewed.count, 1);
  });
  await prisma.labRecord.delete({ where: { id: lease.id } });

  // Cleanup can still own the ledger after the run and its ordinary leases end.
  // Only acknowledge the synthetic action, without executing any external work.
  const owner = { workspaceId: otherWorkspaceId, userId };
  const flow = await prisma.flow.create({ data: { ...owner, name: 'Cleanup', steps: '[]' } });
  const run = await prisma.run.create({ data: { ...owner, flowId: flow.id, status: 'passed',
    targetUrl: 'https://cleanup.invalid', finishedAt: new Date(), qualityFinalizedAt: new Date() } });
  const claim = 'cleanup-claim';
  await prisma.runDataLease.create({ data: {
    ...owner, runId: run.id, status: 'cleaning', token: 'ended', expiresAt: new Date(0),
    cleanupClaimToken: claim, cleanupClaimExpiresAt: new Date(Date.now() + 45_000),
    encryptedContext: encodeManagedValue({ variables: {}, secretValues: [] }),
    ledger: JSON.stringify({ setup: [], cleanup: ['running'] }),
  } });
  await checkWriteDuringImport(() => prisma.$transaction(tx => acknowledgeRunDataAction(
    tx, run.id, claim, 'cleanup', 0, { ok: true, variables: {}, secretValues: [] },
  )));
  const saved = await prisma.runDataLease.findUniqueOrThrow({ where: { runId: run.id } });
  assert.deepEqual(JSON.parse(saved.ledger).cleanup, ['succeeded']);
  await prisma.flow.delete({ where: { id: flow.id } });
  await reportTransaction(tx => tx.labRecord.deleteMany({ where: pending }));
  assert.equal(await prisma.labRecord.count({ where: pending }), 0);
  console.log('Report imports preserved readiness, lease renewals and cleanup acknowledgements, and rolled back for a safe retry.');
}

try {
  const user=await prisma.user.create({data:{email:'owner@report-api.test',password:'unused',workspace:'Report API'}}), viewer=await prisma.user.create({data:{email:'viewer@report-api.test',password:'unused',workspace:'Report API'}});
  const ws=await prisma.workspace.create({data:{ownerId:user.id,name:'Report API',slug:'report-api'}}), other=await prisma.workspace.create({data:{ownerId:user.id,name:'Other',slug:'report-other'}});
  await checkImportAvailability(ws.id, other.id, user.id);
  await prisma.workspaceMember.createMany({data:[{userId:user.id,workspaceId:ws.id,role:'owner'},{userId:viewer.id,workspaceId:ws.id,role:'viewer'},{userId:user.id,workspaceId:other.id,role:'owner'}]});
  const token=await createSessionToken(user.id,ws.id), readonly=await createSessionToken(viewer.id,ws.id), foreign=await createSessionToken(user.id,other.id);
  const request=async(path,method='GET',body,auth=token,type='application/json')=> { const res=await app.request(path,{method,headers:{Authorization:`Bearer ${auth}`,'Content-Type':type},body:body===undefined?undefined:type==='application/json'?JSON.stringify(body):body}); return {status:res.status,data:res.headers.get('content-type')?.includes('json')?await res.json():await res.text()}; };
  const xml='<testsuites><testsuite name="Checkout"><properties><property name="api_token" value="must-hide-value"/></properties><testcase name="success" classname="App" time="0.101"/><testcase name="assertion" classname="App"><failure type="AssertionError" message="must-hide-value expected"/></testcase><testcase name="crash" classname="App"><error message="Service unavailable"/></testcase><testcase name="disabled" classname="App"><skipped message="Pending setup"/></testcase><system-out>must-hide-value emitted</system-out></testsuite></testsuites>';
  const payload={format:'junit',framework:'pest',xml,reportId:'job-1',suiteName:'CI smoke'};
  const first=await request('/api/import','POST',payload); assert.equal(first.status,201,JSON.stringify(first)); assert.equal(first.data.imported,4); assert.equal(first.data.duplicate,false); assert.deepEqual(first.data.runs.map(r=>r.status).sort(),['error','failed','passed','skipped']);
  const again=await request('/api/import/junit','POST',payload); assert.equal(again.data.duplicate,true); assert.equal(await prisma.run.count({where:{workspaceId:ws.id}}),4);
  const conflict=await request('/api/import','POST',{...payload,xml:xml.replace('Service unavailable','Different')}); assert.equal(conflict.status,409);
  const raw=await request('/api/import/junit?framework=junit&reportId=raw-job','POST','<testsuite name="Java"><testcase name="native"/></testsuite>',token,'application/xml'); assert.equal(raw.status,201,JSON.stringify(raw));
  assert.equal((await request('/api/import','POST',payload,readonly)).status,403);
  assert.equal((await request('/api/import/junit','POST',{xml:'<!DOCTYPE testsuite [<!ENTITY x SYSTEM "file:///etc/passwd">]><testsuite/>',framework:'junit'})).status,400);
  const report=await prisma.importedReport.findUniqueOrThrow({where:{id:first.data.importId}}); const stored=await prisma.run.findMany({where:{importedReportId:report.id}}); assert(!JSON.stringify([report,stored]).includes('must-hide-value')); assert(!report.metadata.includes('<testsuites>'));
  const skipped=first.data.runs.find(r=>r.status==='skipped'); const detail=await request(`/api/runs/${skipped.id}`); assert.equal(detail.data.qualityVerdict.status,'failed'); assert(detail.data.qualityVerdict.reasons.includes('execution_skipped'));
  const skipXml=await request(`/api/reports/runs/${skipped.id}/junit`); assert.equal(skipXml.status,200); assert.equal(parseJUnitXml(skipXml.data).results[0].status,'skipped');
  assert.equal((await request(`/api/reports/runs/${skipped.id}/junit`,'GET',undefined,foreign)).status,404);
  assert.equal((await request(`/api/flows/${skipped.flowId}/run`,'POST',{targetUrl:'https://target.test'})).status,422);
  assert.equal((await request('/api/investigations/sessions','POST',{flowId:skipped.flowId,targetUrl:'https://target.test'})).status,422);
  const failedSource=await prisma.run.findFirstOrThrow({where:{importedReportId:report.id,status:'failed'}});
  assert(failedSource.failureClusterId);
  assert.equal((await request(`/api/quality/clusters/${failedSource.failureClusterId}/rerun`,'POST',{})).status,422);
  const batch=await request(`/api/reports/suites/${first.data.suiteId}/batches`); assert.equal(batch.data.items.length,1); assert.equal((await request(`/api/reports/suites/${first.data.suiteId}/junit`)).status,400);
  const exported=await request(`/api/reports/suites/${first.data.suiteId}/junit?batchId=${encodeURIComponent(batch.data.items[0].id)}`); assert.equal(exported.status,200); const cases=parseJUnitXml(exported.data).results; assert.equal(cases.length,4); assert.equal(cases.filter(t=>t.status==='skipped').length,1); assert(!exported.data.includes('must-hide-value'));
  const second=await request('/api/import','POST',{...payload,reportId:'job-2'}); assert.equal(second.status,201); assert.equal(await prisma.flow.count({where:{workspaceId:ws.id,source:'pest'}}),4); assert.equal(await prisma.suiteFlow.count({where:{suiteId:first.data.suiteId}}),4);
  const history=await request('/api/reports/imports'); assert.equal(history.data.items.length,3); assert.equal(history.data.items.find(i=>i.reportId==='job-1').summary.skipped,1); assert.equal((await request('/api/reports/imports','GET',undefined,foreign)).data.items.length,0);
  const duplicateIds=await request('/api/import','POST',{framework:'custom',reportId:'invalid-ids',results:[{title:'a',testId:'same',status:'passed'},{title:'b',testId:'same',status:'passed'}]}); assert.equal(duplicateIds.status,400); assert.equal(await prisma.importedReport.count({where:{reportId:'invalid-ids'}}),0);
  const failed=first.data.runs.find(r=>r.status==='failed'); const error=first.data.runs.find(r=>r.status==='error'); assert.equal(parseJUnitXml((await request(`/api/reports/runs/${failed.id}/junit`)).data).results[0].status,'failed'); assert.equal(parseJUnitXml((await request(`/api/reports/runs/${error.id}/junit`)).data).results[0].status,'error');
  const concurrentPayload={...payload,reportId:'concurrent-job'}; const beforeConcurrent=await prisma.run.count({where:{workspaceId:ws.id}}); const concurrent=await Promise.all([request('/api/import','POST',concurrentPayload),request('/api/import','POST',concurrentPayload)]); assert(concurrent.every(result=>result.status===201),JSON.stringify(concurrent)); assert.deepEqual(concurrent.map(result=>result.data.duplicate).sort(),[false,true]); assert.equal(await prisma.importedReport.count({where:{workspaceId:ws.id,framework:'pest',reportId:'concurrent-job'}}),1); assert.equal(await prisma.run.count({where:{workspaceId:ws.id}}),beforeConcurrent+4);
  const retained=parseJUnitXml(exported.data); assert.equal(retained.metadata.suites.find(suite=>suite.name==='Checkout').stdout,'[REDACTED] emitted'); assert(retained.results.every(test=>test.properties.some(property=>property.name==='api_token' && property.value==='[REDACTED]')));
  const { freezeFlowDefinition }=await import('../src/server/definitions.ts');
  const retryFlow=await prisma.flow.create({data:{workspaceId:ws.id,userId:user.id,name:'Platform retries',source:'web',steps:JSON.stringify([{id:'retry-step',action:'click',selector:'#submit',tag_name:'button',url:'https://app.test',timestamp:0,source:'web'}]),stepCount:1}});
  const frozen=await freezeFlowDefinition(prisma,ws.id,retryFlow.id,user.id), base={workspaceId:ws.id,userId:user.id,flowId:retryFlow.id,targetUrl:'https://app.test',qualityFinalizedAt:new Date(),finishedAt:new Date(),metrics:'{"required":false}',accessibility:'{"required":false}',...frozen};
  const failedAttempt=await prisma.run.create({data:{...base,status:'failed',attempt:1,maxAttempts:2,createdAt:new Date(Date.now()-1000),duration:40}}); await prisma.stepResult.create({data:{runId:failedAttempt.id,stepId:'retry-step',stepIndex:0,action:'click',selector:'#submit',status:'failed',errorMessage:'initial attempt failed',duration:40}});
  const passedAttempt=await prisma.run.create({data:{...base,status:'passed',attempt:2,maxAttempts:2,retryOfId:failedAttempt.id,duration:20}}); await prisma.stepResult.create({data:{runId:passedAttempt.id,stepId:'retry-step',stepIndex:0,action:'click',selector:'#submit',status:'passed',duration:20}});
  const retryExport=await request(`/api/reports/runs/${failedAttempt.id}/junit`); assert.equal(retryExport.status,200); const retryCase=parseJUnitXml(retryExport.data).results[0]; assert.equal(retryCase.status,'passed'); assert.deepEqual(retryCase.attempts.map(attempt=>attempt.status),['failed','passed']); assert.equal(retryCase.retries,1); assert.equal(retryCase.attempts[0].message,'initial attempt failed');
  await prisma.qualityPolicy.upsert({where:{workspaceId:ws.id},create:{workspaceId:ws.id,performanceEnabled:true,accessibilityEnabled:true},update:{performanceEnabled:true,accessibilityEnabled:true}});
  const required=await request('/api/import','POST',{framework:'pest',reportId:'required-checks',results:[{title:'Functional pass without platform measurements',status:'passed'}]}); assert.equal(required.status,201);
  const requiredRun=await request(`/api/runs/${required.data.runs[0].id}`); assert.equal(requiredRun.data.status,'passed'); assert.equal(requiredRun.data.qualityVerdict.status,'failed'); assert(requiredRun.data.qualityVerdict.reasons.includes('performance_unavailable')); assert(requiredRun.data.qualityVerdict.reasons.includes('accessibility_unavailable'));
  const gatedXml=parseJUnitXml((await request(`/api/reports/runs/${required.data.runs[0].id}/junit`)).data); assert.equal(gatedXml.results[0].status,'error');
  const makeProject = (name, workspaceId = ws.id) => prisma.project.create({data:{workspaceId, name, nameKey:name.toLowerCase(), createdById:user.id}});
  const a = await makeProject("Web"), b = await makeProject("Store"), outside = await makeProject("Isolated", other.id);
  const scoped = (reportId, fields = {}) => request('/api/import','POST',{...payload,reportId,...fields});
  const bad = await scoped("bad-scope",{projectId: outside.id});
  assert.equal(bad.status,400);
  assert(!JSON.stringify(bad).includes('Isolated'));
  assert.equal((await scoped("mixed-scope",{projectId:a.id,projectName:b.name})).status,400);
  const adopted = await scoped("adopt",{projectName:' wEb '});
  assert.equal(adopted.status,201,JSON.stringify(adopted));
  assert.equal(adopted.data.suiteId,first.data.suiteId);
  assert.equal(adopted.data.placement.adoptedTests,4);
  assert.equal(adopted.data.placement.adoptedSuite,true);
  assert.deepEqual((await scoped("adopt",{projectName:"wEb"})).data.placement,adopted.data.placement);
  const secondProject = await scoped("secondProject",{projectId:b.id});
  assert.equal(secondProject.data.placement.testsInOtherProjects,4);
  assert.notEqual(secondProject.data.suiteId,adopted.data.suiteId);
  assert.equal(await prisma.flow.count({where:{projectId:a.id}}),4);
  assert.equal((await scoped("ambiguous")).status,409);
  assert.equal((await scoped("third",{projectName:b.id})).data.suiteId,secondProject.data.suiteId);
  const redacted = await request('/api/import','POST',{framework:'custom',projectId:a.id,reportId:"no-step",results:[{title:"Setup",status:"error",steps:[{title:"Starting",status:"passed"}]}]});
  assert.equal(redacted.status,201,JSON.stringify(redacted));
  const interrupted = await prisma.run.findUniqueOrThrow({where:{id:redacted.data.runs[0].id},include:{failureCluster:true}});
  assert.equal(interrupted.failureCluster.category,"execution");
  console.log('Reporter API passed: isolated migrations, durable imports, truthful outcomes, redaction, scoped exports, explicit batches, stable flow identity, required quality gates, permissions and rollback.');
} finally { await disconnectDatabase(); await rm(dir,{recursive:true,force:true}); }
