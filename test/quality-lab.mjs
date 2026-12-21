import assert from 'node:assert/strict';
import { generatePairwise } from '../src/lib/quality-lab/pairwise.ts';
import { parseSourceCoverage, parseMutationReport, parseZapReport } from '../src/lib/quality-lab/reports.ts';
import { executeMutationFixture } from '../src/lib/quality-lab/runtime.ts';
import { shrinkCandidates } from '../src/lib/quality-lab/fuzz.ts';

const factors=[{name:'browser',values:['c','f','w']},{name:'role',values:['admin','viewer']},{name:'tenant',values:['a','b']},{name:'theme',values:['light','dark']}];
const matrix=generatePairwise({name:'cover',factors,exclusions:[{browser:'w',role:'admin'}],maxRows:50});assert(matrix.complete);assert(matrix.rows.length<24);assert(matrix.rows.every(row=>!(row.browser==='w'&&row.role==='admin')));
for(let a=0;a<factors.length;a++)for(let b=a+1;b<factors.length;b++)for(const x of factors[a].values)for(const y of factors[b].values){if(factors[a].name==='browser'&&x==='w'&&factors[b].name==='role'&&y==='admin')continue;assert(matrix.rows.some(row=>row[factors[a].name]===x&&row[factors[b].name]===y),'uncovered feasible pair');}
assert.throws(()=>generatePairwise({name:'invalid',factors,exclusions:[{unknown:'x'}]}));assert.throws(()=>generatePairwise({name:'too-small',factors,maxRows:1}));assert.throws(()=>generatePairwise({name:'empty',factors,exclusions:[{}]}));
const lcov=parseSourceCoverage('lcov','TN:testA\nSF:src/cart.ts\nDA:1,2\nDA:2,0\nBRDA:1,0,0,1\nBRDA:1,0,1,-\nend_of_record\n');assert.equal(lcov.linePercent,50);assert.deepEqual(lcov.branches,{covered:1,total:2});
const jacoco=parseSourceCoverage('jacoco','<?xml version="1.0"?><!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "report.dtd"><report name="java"><package name="app"><sourcefile name="Cart.java"><line nr="1" mi="0" ci="3" mb="1" cb="1"/><line nr="2" mi="3" ci="0" mb="0" cb="0"/></sourcefile></package></report>');assert.equal(jacoco.linePercent,50);assert.equal(jacoco.files[0].path,'app/Cart.java');
const clover=parseSourceCoverage('clover','<coverage><project><file name="src/Cart.php"><line num="1" type="stmt" count="2"/><line num="2" type="stmt" count="0"/><line num="1" type="cond" truecount="1" falsecount="0"/></file></project></coverage>');assert.equal(clover.linePercent,50);assert.deepEqual(clover.branches,{covered:1,total:2});
assert.throws(()=>parseSourceCoverage('jacoco','<!DOCTYPE report [<!ENTITY x SYSTEM "file:///etc/passwd">]><report>&x;</report>'));assert.throws(()=>parseSourceCoverage('clover','<coverage><file name="../secret"><line num="1" type="stmt" count="1"/></file></coverage>'));assert.throws(()=>parseSourceCoverage('lcov','SF:empty\nend_of_record'));assert.throws(()=>parseSourceCoverage('lcov','SF:bad\nDA:1,-1'));
const report={schemaVersion:'1.0',files:{'src/cart.js':{mutants:[{id:'1',status:'Killed'},{id:'2',status:'Timeout'},{id:'3',status:'Survived'},{id:'4',status:'NoCoverage'}]}}};const mutations=parseMutationReport('stryker',report,75);assert.equal(mutations.score,50);assert.equal(mutations.gate.passed,false);assert.equal(parseMutationReport('pest',report,50).gate.passed,true);assert.throws(()=>parseMutationReport('pest',{score:100}));assert.equal(parseMutationReport('stryker',{schemaVersion:'1',files:{'x.js':{mutants:[{id:'x',status:'Pending'}]}}}).gate.passed,false);
const fixture=await executeMutationFixture({fixture:'clamp',tests:[{input:[-1,0,10],expected:0},{input:[20,0,10],expected:10},{input:[5,0,10],expected:5}],minimumScore:100});assert.equal(fixture.score,100);assert.equal(fixture.originalPassed,true);assert(fixture.testsExecuted===12);const weak=await executeMutationFixture({fixture:'clamp',tests:[{input:[0,0,10],expected:0}],minimumScore:80});assert.equal(weak.gate.passed,false);await assert.rejects(executeMutationFixture({fixture:'clamp',tests:[{input:[0],expected:42}]}),/original fixture/);
const instance = { uri: "https://example.test/page?hidden=1" };
const validAlert = { pluginid: "10001", name: "Header issue", riskcode: "1", instances: [instance] };
const parseAlert = (patch, origin) => parseZapReport({site:[{alerts:[{...validAlert,...patch}]}]}, 1, origin);
for (const riskcode of [null, true, false, [], ["1"], "1.0", " 0", " ", {}, -1, 4, 1.5]) {
  assert.throws(() => parseAlert({riskcode}), /risk code/);
}
for (const instances of [null, [], [{}], [null], [instance, {}], [{uri:"oops"}]]) {
  assert.throws(() => parseAlert({instances}), /instances/);
}
for (const patch of [{pluginid:undefined}, {pluginid:false}, {name:" "}]) {
  assert.throws(() => parseAlert(patch), /identity/);
}
assert.throws(() => parseAlert({}, "https://other.example.test"), /instances/);
const limited = parseAlert({riskcode:0, pluginid:undefined, alertRef:"10001-1"}, "https://example.test");
assert.equal(limited.gate.passed,true);
assert.equal(limited.alerts[0].count,1);
assert(!JSON.stringify(limited).includes("hidden"));
const zap=parseZapReport({site:[{alerts:[{pluginid:'10001',name:'Header issue',riskcode:'2',confidence:'2',instances:[{uri:'https://example.test/'}]}]}]},1);assert.equal(zap.gate.passed,false);assert.equal(zap.alerts[0].risk,2);assert.equal(parseZapReport({site:[{alerts:[]}]},1).gate.passed,true);assert.throws(()=>parseZapReport({site:[]}));assert(shrinkCandidates({x:20}).some(value=>value.x===10));
console.log('Quality Lab pure checks passed: all feasible constrained pairs, exact coverage formats/branches, unsafe XML/path/count rejection, mutation outcome gates, actual local mutation executions, security findings, recursive shrinking.');
