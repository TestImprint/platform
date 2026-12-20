import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync,existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import test from 'node:test';
import {parse} from 'yaml';
import {generateAutomationProject} from '../src/lib/codegen/index.ts';

const flow={id:'flow-workflow-security',name:'Workflow security',definitionHash:'abc123'.repeat(10)+'abcd',revisionId:'rev-frozen'};
const browserSteps=[
  {id:'navigate',action:'navigate',value:'http://recorded.example/'},
  {id:'password',action:'input',selector:'#password',value:'raw-password',sensitive:true},
];
const apiSteps=[{id:'request',action:'api',api:{method:'GET',url:'https://api.example.test/',headers:{Authorization:'Bearer raw-token'},assertions:{status:200}}}];
const PROJECTS=[
  {label:'Playwright TypeScript',target:'playwright-ts',steps:browserSteps,thirdParty:[]},
  {label:'Playwright Java with Maven',target:'playwright-java-junit',steps:browserSteps,thirdParty:[]},
  {label:'Playwright Java with Gradle',target:'playwright-java-junit',steps:browserSteps,options:{buildTool:'gradle'},thirdParty:['gradle/actions/setup-gradle']},
  {label:'Pest browser',target:'pest-browser',steps:browserSteps,thirdParty:['shivammathur/setup-php']},
  {label:'Pest HTTP API',target:'pest-laravel-api',steps:apiSteps,thirdParty:['shivammathur/setup-php']},
  {label:'Appium TypeScript',target:'appium-ts',steps:apiSteps,thirdParty:[]},
];

function generate({target,steps,options}){
  const result=generateAutomationProject({target,definition:{schemaVersion:1,flow,steps},options:{includePlatformPolicies:false,...options}});
  assert.equal(result.capability.supported,true,JSON.stringify(result.capability));
  const content=path=>result.files.find(file=>file.path===path).content;
  const job=parse(content('.github/workflows/testimprint.yml')).jobs.test;
  return {
    job,
    manifest:JSON.parse(content('testimprint.json')),
    testStep:job.steps.find(step=>step.run==='npm test'),
    uploadStep:job.steps.find(step=>step.name==='Upload to TestImprint'),
  };
}
const secretNames=env=>Object.entries(env||{}).filter(([,value])=>String(value).includes('secrets.')).map(([name])=>name);

function runUploadStep({apiKey,npmExitCode=0}){
  const {uploadStep}=generate(PROJECTS[0]);
  const directory=mkdtempSync(join(tmpdir(),'codegen-workflow-'));
  try{
    const log=join(directory,'npm.log');
    const npm=join(directory,'npm');
    writeFileSync(npm,'#!/bin/sh\necho "$*" >> "'+log+'"\nexit '+npmExitCode+'\n');
    chmodSync(npm,0o755);
    // GitHub runs Linux `run` scripts with `bash -e`.
    const result=spawnSync('bash',['-e','-c',uploadStep.run],{encoding:'utf8',env:{PATH:directory+delimiter+process.env.PATH,TESTIMPRINT_API_KEY:apiKey}});
    return {status:result.status,npmCalls:existsSync(log)?readFileSync(log,'utf8').trim().split('\n'):[]};
  }finally{rmSync(directory,{recursive:true,force:true});}
}

for(const project of PROJECTS){
  test(project.label+': third-party actions are pinned to full commit SHAs',()=>{
    const {job}=generate(project);
    const thirdParty=job.steps.map(step=>step.uses).filter(uses=>uses&&!uses.startsWith('actions/'));
    assert.deepEqual(thirdParty.map(uses=>uses.split('@')[0]),project.thirdParty);
    for(const uses of thirdParty)assert.match(uses,/@[0-9a-f]{40}$/);
  });

  test(project.label+': the job-level environment holds no secrets',()=>{
    assert.deepEqual(secretNames(generate(project).job.env),[]);
  });

  test(project.label+': only the test and upload steps receive secrets',()=>{
    const {job,testStep,uploadStep}=generate(project);
    const exposed=job.steps.filter(step=>secretNames(step.env).length);
    assert.deepEqual(exposed,[testStep,uploadStep]);
    assert.deepEqual(secretNames(uploadStep.env),['TESTIMPRINT_API_KEY']);
    assert.equal(testStep.env.TESTIMPRINT_API_KEY,undefined);
  });

  test(project.label+': the test step receives every required variable',()=>{
    const {manifest,testStep}=generate(project);
    assert(manifest.requiredEnvironment.length>0);
    assert.deepEqual(Object.keys(testStep.env).sort(),[...manifest.requiredEnvironment].sort());
  });
}

test('a project with no required variables gets a test step without an empty env block',()=>{
  const {manifest,testStep}=generate({target:'pest-laravel-api',steps:[{id:'health',action:'api',api:{method:'GET',url:'https://api.example.test/health',assertions:{status:200}}}]});
  assert.deepEqual(manifest.requiredEnvironment,[]);
  assert.equal(testStep.env,undefined);
});

test('the upload condition still runs after failures and does not read the step-scoped key',()=>{
  // A step cannot see its own `env` in `if`, so checking the key there would always skip the upload.
  const condition=generate(PROJECTS[0]).uploadStep.if;
  assert.match(condition,/always\(\)/);
  assert.doesNotMatch(condition,/TESTIMPRINT_API_KEY/);
});

test('the upload step skips cleanly when no API key is configured',()=>{
  assert.deepEqual(runUploadStep({apiKey:''}),{status:0,npmCalls:[]});
});

test('the upload step uploads when an API key is configured',()=>{
  assert.deepEqual(runUploadStep({apiKey:'qvk_example'}),{status:0,npmCalls:['run upload']});
});

test('the upload step fails when the upload fails',()=>{
  assert.deepEqual(runUploadStep({apiKey:'qvk_example',npmExitCode:3}),{status:3,npmCalls:['run upload']});
});
