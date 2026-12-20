import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,chmod,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {generateAutomationProject,AUTOMATION_TARGETS,createProjectZip} from '../src/lib/codegen/index.ts';
const hash='abc123'.repeat(10)+'abcd';
const base={schemaVersion:1,flow:{id:'flow-unicode-✓',name:'Quotes \' " \\ $ x </script> 🧪',definitionHash:hash,revisionId:'rev-frozen'},steps:[
 {id:'setup:setup:navigate',action:'navigate',value:'http://recorded.example/path?ok=1'},
 {id:'main-input',action:'input',selector:'[data-name="x\\\"y"]',value:'hello \' " \\ $ €'},
 {id:'main-secret',action:'input',selector:'#password',value:'NEVER-EXPORT-RAW-SECRET',sensitive:true},
 {id:'main-capture',action:'capture',selector:'#name',capture_name:'1-capture.class'},
 {id:'main-assert',action:'assert',selector:'#name',assertion_type:'text_equals',value:'{{1-capture.class}}'},
 {id:'teardown:cleanup:api',action:'api',api:{method:'POST',url:'https://api.example.test/cleanup',headers:{Authorization:'Bearer NEVER-EXPORT-HEADER'},body:'{ "unchanged" : 1 }',assertions:{status:200}}}
]};
const directory=await mkdtemp(join(tmpdir(),'testimprint-codegen-pure-'));let syntaxCount=0;
try{
 const policyCases = [
   [{ requireVisualApproval: true, visualThreshold: 0.015 }, 'VISUAL_APPROVAL', 'Visual approval', /1\.5%/],
   [{ accessibilityEnabled: true }, 'ACCESSIBILITY', 'Accessibility', /standard/],
   [{ performanceEnabled: true }, 'PERFORMANCE_BUDGETS', 'Performance budgets', /limits/],
   [{ autoQuarantine: true }, 'AUTO_QUARANTINE', 'Automatic quarantine', /flaky/],
   [{ retryLimit: 1, retryOnlyFlaky: true }, 'RETRY_POLICY', 'Retry policy', /1 retry.*only flaky/],
   [{ retryLimit: 3, retryOnlyFlaky: false }, 'RETRY_POLICY', 'Retry policy', /3 retries.*all eligible/],
 ];
 for (const [qualityPolicy, code, label, description] of policyCases) {
   const input = { target: 'playwright-ts', definition: { ...base, qualityPolicy } };
   const strict = generateAutomationProject(input);
   assert.equal(strict.capability.supported, false);
   assert.deepEqual(strict.capability.issues.map(issue => issue.code), ['PLATFORM_POLICIES']);
   const [check] = strict.capability.platformChecks;
   assert.equal(strict.capability.platformChecks.length, 1);
   assert.equal(check.code, code);
   assert.equal(check.label, label);
   assert.match(check.description, description);
   const actions = generateAutomationProject({ ...input, options: { includePlatformPolicies: false } });
   assert.equal(actions.capability.supported, true);
   assert.deepEqual(actions.capability.platformChecks, [check]);
   assert(actions.capability.warnings.some(warning => warning.includes('original frozen platform policy')));
 }
 const inactive = generateAutomationProject({
   target: 'playwright-ts',
   definition: { ...base, qualityPolicy: { retryLimit: 0, retryOnlyFlaky: true, visualThreshold: 0.05, retentionDays: 60 } },
 });
 assert.equal(inactive.capability.supported, true);
 assert.deepEqual(inactive.capability.platformChecks, []);
 for(const target of AUTOMATION_TARGETS){const definition=structuredClone(base);if(target==='pest-laravel-api'||target==='appium-ts')definition.steps=definition.steps.filter(s=>s.action==='api');const input={target,definition,environment:{variables:[{key:'SOURCE',isSecret:true,value:'MUST-NOT-EXPORT-ENV'}]},options:{generationId:'generation-frozen',includePlatformPolicies:false}};const before=JSON.stringify(input);const result=generateAutomationProject(input);assert.equal(result.capability.supported,true,JSON.stringify(result.capability));assert.equal(JSON.stringify(input),before,'compiler must not mutate the frozen input');assert(result.files.length>=12);assert.equal(result.metadata.flowId,base.flow.id);assert.equal(result.metadata.definitionHash,hash);const serialized=JSON.stringify(result);for(const secret of ['NEVER-EXPORT-RAW-SECRET','NEVER-EXPORT-HEADER','MUST-NOT-EXPORT-ENV'])assert(!serialized.includes(secret),target+' leaked source credential');assert(result.files.some(f=>f.path==='.github/workflows/testimprint.yml'));assert(result.files.some(f=>f.path==='scripts/upload-report.mjs'));const manifest=JSON.parse(result.files.find(f=>f.path==='testimprint.json').content);assert.equal(manifest.generationId,'generation-frozen');assert.equal(manifest.framework,target.startsWith('pest')?'pest':target==='appium-ts'?'appium':target==='playwright-ts'?'playwright':'junit');assert(result.capability.warnings.some(w=>w.includes('original frozen platform policy')));const data=JSON.parse(result.files.find(f=>f.path==='testimprint-flow.json').content);assert.equal(data.steps.at(-1).api.body,'{ "unchanged" : 1 }','preserve exact nonsecret body bytes');const archive=createProjectZip(result.files);assert.equal(new DataView(archive.buffer).getUint32(0,true),0x04034b50);assert.deepEqual(archive,createProjectZip(result.files),'archive must be deterministic');
  for(const file of result.files){const destination=join(directory,target,file.path);await mkdir(dirname(destination),{recursive:true});await writeFile(destination,file.content);if(file.path.endsWith('.mjs')){const check=spawnSync(process.execPath,['--check',destination],{encoding:'utf8'});assert.equal(check.status,0,target+': '+file.path+'\n'+check.stderr);syntaxCount++;}if(file.path.endsWith('.php')&&spawnSync('php',['-v'],{encoding:'utf8'}).status===0){const check=spawnSync('php',['-l',destination],{encoding:'utf8'});assert.equal(check.status,0,check.stderr||check.stdout);syntaxCount++;}}
  // Annotation preserves XML structure, metadata, repeatability and diagnostic redaction.
  const root=join(directory,target);const path=manifest.reportPaths[0].endsWith('.xml')?manifest.reportPaths[0]:manifest.reportPaths[0]+'/TEST-flow.xml';await mkdir(dirname(join(root,path)),{recursive:true});await writeFile(join(root,path),'<?xml version="1.0"?><testsuites><testsuite name="safe"><testcase name="stable" classname="flow"><failure message="value &quot;super-secret&lt;x&gt;&quot; &gt; expected"><![CDATA[super-secret<x>]]></failure><system-out>super-secret&lt;x&gt;</system-out></testcase><testcase name="skipped"/></testsuite></testsuites>');await writeFile(join(root,'.testimprint-secrets.json'),JSON.stringify(['super-secret<x>']));let check=spawnSync(process.execPath,['scripts/annotate-report.mjs'],{cwd:root,encoding:'utf8'});assert.equal(check.status,0,check.stderr);const annotated=await readFile(join(root,path),'utf8');assert(!annotated.includes('super-secret'));assert.equal((annotated.match(/name="testimprint.flowId"/g)||[]).length,2);assert(annotated.includes('name="testimprint.generationId"'));check=spawnSync(process.execPath,['scripts/annotate-report.mjs'],{cwd:root,encoding:'utf8'});assert.equal(check.status,0,check.stderr);assert.equal((await readFile(join(root,path),'utf8')).match(/name="testimprint.flowId"/g).length,2);
  if(target==='playwright-java-junit'){const fake=join(root,'interrupted-maven.mjs');await writeFile(fake,"#!/usr/bin/env node\nprocess.kill(process.pid,'SIGTERM');\n");await chmod(fake,0o700);const interrupted=spawnSync(process.execPath,['scripts/run-tests.mjs'],{cwd:root,env:{...process.env,TESTIMPRINT_MAVEN:fake},encoding:'utf8'});assert.notEqual(interrupted.status,0,'signaled runtime must fail');assert.equal(JSON.parse(await readFile(join(root,'.testimprint-run.json'),'utf8')).status,'interrupted');await assert.rejects(()=>access(join(root,path)),'previous invocation report must be removed');const upload=spawnSync(process.execPath,['scripts/upload-report.mjs'],{cwd:root,env:{...process.env,TESTIMPRINT_API_URL:'http://127.0.0.1:1',TESTIMPRINT_API_KEY:'fixture'},encoding:'utf8'});assert.notEqual(upload.status,0);assert(upload.stderr.includes('interrupted/stale reports cannot be uploaded'));await writeFile(fake,"#!/usr/bin/env node\nimport fs from 'node:fs';fs.mkdirSync('target/surefire-reports',{recursive:true});fs.writeFileSync('target/surefire-reports/TEST-fresh.xml','<testsuites><testsuite><testcase name=\"fresh\"/></testsuite></testsuites>');\n");await writeFile(join(root,'scripts/annotate-report.mjs'),"process.kill(process.pid,'SIGTERM');\n");const annotationKilled=spawnSync(process.execPath,['scripts/run-tests.mjs'],{cwd:root,env:{...process.env,TESTIMPRINT_MAVEN:fake},encoding:'utf8'});assert.notEqual(annotationKilled.status,0,'signaled annotator must fail');assert.equal(JSON.parse(await readFile(join(root,'.testimprint-run.json'),'utf8')).status,'interrupted');}

 }
 function rejects(change,code,target='playwright-ts'){const definition=structuredClone(base);change(definition);const r=generateAutomationProject({target,definition});assert.equal(r.capability.supported,false);assert.equal(r.files.length,0);assert(r.capability.issues.some(i=>i.code===code),JSON.stringify(r.capability));}
 for (const target of AUTOMATION_TARGETS) {
   for (const definition of [
     { assertions: { xml: [{ path: '//o:order', operator: 'exists' }], namespaces: { o: 'urn:orders' } } },
     { assertions: { soapFault: 'reject' } },
     { assertions: { soapFault: 'expect', status: 500 } },
     { headers: { soapaction: '""' } },
     { headers: { 'Content-Type': 'application/soap+xml; charset=utf-8' } },
     { body: '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Body/></env:Envelope>' },
     { headers: { 'Content-Type': 'application/xml' }, body: '<order>{{ORDER_ID}}</order>' },
   ]) {
     rejects(d => {
       d.steps = [{ id: 'xml-check', action: 'api', api: { method: 'POST', url: '/orders', ...definition } }];
     }, 'API_XML_UNSUPPORTED', target);
   }
 }
 const plainXml = generateAutomationProject({
   target: 'playwright-ts',
   definition: { ...base, steps: [{ id: 'plain-xml', action: 'api', api: {
     method: 'POST', url: '/orders', headers: { 'Content-Type': 'text/xml' }, body: '<order>42</order>',
   } }] },
 });
 assert.equal(plainXml.capability.supported, true, 'A static non-SOAP XML request with HTTP status checks can still be exported');
 rejects(d=>d.steps.push({id:'javascript',action:'js',value:'process.exit(0)'}),'ACTION_UNSUPPORTED');rejects(d=>d.steps[0].mobile={command:'tap'},'ACTION_UNSUPPORTED');rejects(d=>d.networkMocks=[{}],'NETWORK_MOCKS');rejects(d=>d.runnerLab={resources:['managed']},'RUNNER_RESOURCES');rejects(d=>d.steps[4].assertion_type='made-up','ASSERTION_UNSUPPORTED');rejects(d=>d.qualityPolicy={retryLimit:1},'PLATFORM_POLICIES');rejects(d=>d.steps[1].selector='xpath=//button','SELECTOR_UNSUPPORTED','pest-browser');rejects(d=>d.steps[5].api.assertions.schema={type:'object'},'API_SCHEMA_UNSUPPORTED','playwright-java-junit');rejects(d=>d.steps[5].api.assertions.schema={$ref:'https://external/schema'},'API_SCHEMA_UNSUPPORTED');rejects(d=>d.steps[5].api.headers={'Content-Length':'2'},'API_HEADER');rejects(d=>d.steps[5].api.url='https://user:password@api.test','URL_UNSUPPORTED');rejects(d=>d.steps[5].api.captures=[{name:'bad name',path:'$.id'}],'API_CAPTURE');rejects(d=>d.steps[0]=null,'ACTION_UNSUPPORTED');
 const reserved=generateAutomationProject({target:'playwright-ts',definition:{...base,steps:[{id:'request',action:'api',api:{method:'GET',url:'https://example.test/',headers:{Authorization:'Bearer {{TESTIMPRINT_API_KEY}}'}}}]}});const reservedManifest=JSON.parse(reserved.files.find(f=>f.path==='testimprint.json').content);assert.notEqual(reservedManifest.bindings.TESTIMPRINT_API_KEY.environmentName,'TESTIMPRINT_API_KEY','application credentials cannot overwrite upload token');
 const body=generateAutomationProject({target:'pest-laravel-api',definition:{...base,steps:[{id:'body',action:'api',sensitive:true,api:{method:'POST',url:'https://example.test/',body:'{"field":"body-private-secret"}'}}]}});assert(!JSON.stringify(body).includes('body-private-secret'));assert(JSON.parse(body.files.find(f=>f.path==='testimprint-flow.json').content).steps[0].api.body.startsWith('{{'));
 for(const path of ['../escape','/absolute','C:/drive','dir\\file','a/../b','a//b'])assert.throws(()=>createProjectZip([{path,content:'x'}]));assert.throws(()=>createProjectZip([{path:'a',content:'x'},{path:'a',content:'y'}]));
 console.log('Code generation passed: five complete projects, '+syntaxCount+' generated JS/PHP syntax checks, deterministic ZIP, frozen metadata, secret placeholders, dictionary captures, exact body preservation, strict capability rejection, report annotation/redaction/retry identity and signaled/stale-report rejection.');
}finally{await rm(directory,{recursive:true,force:true});}
