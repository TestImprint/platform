import assert from 'node:assert/strict';
import { mkdtemp,rm,access } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { executeZap } from '../src/lib/quality-lab/runtime.ts';
const home=process.env.QUALITY_LAB_ZAP_HOME,java=process.env.QUALITY_LAB_JAVA;
if(!home||!java){if(process.env.QUALITY_LAB_REQUIRE_ZAP==='1')throw Error('QUALITY_LAB_ZAP_HOME and QUALITY_LAB_JAVA are required');console.log('Actual standalone ZAP regression skipped: configure a verified local scanner distribution + Java17+.');process.exit(0);}
await access(join(home,'zap-2.17.0.jar'));const directory=await mkdtemp(join(tmpdir(),'testimprint-quality-zap-'));let requests=0;
const server=createServer((req,res)=>{requests++;res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><html lang="en"><head><title>Owned ZAP fixture</title></head><body><h1>Scanner fixture</h1><a href="/second">Second static page</a></body></html>');});await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
const proxy=createServer();await new Promise(r=>proxy.listen(0,'127.0.0.1',r));const port=proxy.address().port;await new Promise(r=>proxy.close(r));
Object.assign(process.env,{ALLOW_PRIVATE_TESTING_SERVICES:'1',QUALITY_LAB_ZAP_ALLOWED_ORIGINS:JSON.stringify({fixture:[origin]}),QUALITY_LAB_ZAP_COMMAND:JSON.stringify([java,'-Djava.awt.headless=true','-Xmx512m','-jar',join(home,'zap-2.17.0.jar'),'-cmd','-dir',directory,'-port',String(port),'-config','autoupdate.checkOnStart=false','-config','autoupdate.downloadNewRelease=false','-config','ascan.maxScanDurationInMins=1','-config','spider.maxDuration=1','-config','connection.timeoutInSecs=3','-quickurl','{target}','-quickout','{report}'])});
try{const result=await executeZap({targetUrl:origin,maximumRisk:0,authorized:true,_workspaceId:"fixture"},AbortSignal.timeout(240000));assert.equal(result.engine,'zap');assert(result.siteCount>0);assert(requests>2,'Scanner did not make actual target requests');assert(result.alerts.length>0,'Expected actual missing-header findings');assert.equal(result.gate.passed,false);console.log('Actual ZAP2.17 standalone adapter passed: '+requests+' owned loopback requests, '+result.alerts.length+' measured alerts, fresh JSON report + threshold gate; verified Java distribution.');}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await rm(directory,{recursive:true,force:true});}
