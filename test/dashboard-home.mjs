import assert from 'node:assert/strict';
import { completedOutcomes } from '../src/lib/run-history.ts';
import { activityBars, axisStep } from '../src/components/dashboard/activity.ts';
import { activeRuns, assignedFailures, dashboardHomeQueries, dashboardReleaseQuery, queueState, readinessReasons, relativeTime, releaseScope } from '../src/components/dashboard-home.ts';

assert.equal(completedOutcomes({ running: 2, skipped: 1 }).passRate, '—');
assert.deepEqual(completedOutcomes({ passed: 39, failed: 7, error: 2, pending: 3 }), {
  passed: 39, failed: 7, error: 2, finished: 48, passRate: '81.3%',
});
const activity = {
  today: '2026-01-02',
  buckets: [{ date: '2025-12-31', passed: 4, failed: 1, error: 1, avgDuration: null }],
};
const week = activityBars(activity, 7);
assert.equal(week[0].start, '2025-12-27');
assert.equal(week.at(-1).end, activity.today);
assert.deepEqual(week.map(day => day.total), [0, 0, 0, 0, 6, 0, 0]);
const quarter = activityBars(activity, 90);
assert.equal(quarter.length, 13);
assert.deepEqual([quarter[0].start, quarter[0].end], ['2025-10-05', '2025-10-10']);
assert.deepEqual([quarter.at(-1).start, quarter.at(-1).end], ['2025-12-27', activity.today]);
assert.equal(quarter.reduce((total, bar) => total + bar.total, 0), 6);
assert.equal(axisStep(15), 5);

const failure=(id,priority,status='open',assigneeId='me',lastSeenAt='2026-11-18T12:00:00Z')=>({id,priority,status,assigneeId,lastSeenAt});
const mine=assignedFailures([failure('recent','low'),failure('urgent','critical','acknowledged'),failure('closed','critical','resolved'),failure('foreign','critical','open','other'),failure('recent','low')],'me');
assert.deepEqual(mine.map(item=>item.id),['urgent','recent'],'only unresolved work assigned to the viewer belongs in their queue');
const active=activeRuns([{id:'closed',status:'passed',createdAt:'2026-11-18T10:00:00Z'},{id:'queued',status:'pending',createdAt:'2026-11-18T10:00:00Z'},{id:'new',status:'running',createdAt:'2026-11-18T12:00:00Z'},{id:'old',status:'running',createdAt:'2026-11-18T11:00:00Z'},{id:'prepared',status:'preparing',createdAt:'2026-11-18T09:00:00Z'},{id:'queued',status:'pending',createdAt:'2026-11-18T10:00:00Z'}]);
assert.deepEqual(active.map(item=>item.id),['old','new','queued','prepared'],'active work is deduplicated, running first, with older executions visible first');
const releases=[{id:'archived',status:'archived',createdAt:'2026-11-18',targetDate:'2026-11-01'},{id:'released',status:'released',createdAt:'2026-11-18',targetDate:'2026-11-01'},{id:'draft',status:'draft',createdAt:'2026-11-18',targetDate:'2026-11-01'},...Array.from({length:8},(_,index)=>({id:'active-'+index,status:'active',createdAt:'2026-11-18',targetDate:index===7?null:'2026-11-'+String(20+index).padStart(2,'0')}))];
const original=JSON.stringify(releases);assert.deepEqual(releaseScope(releases).map(item=>item.id),['active-0','active-1','active-2','active-3','active-4','active-5']);assert.equal(JSON.stringify(releases),original,'release selection must not mutate cached API data');
assert.deepEqual(releaseScope([{id:'undated',status:'active',createdAt:'2026-11-18',targetDate:null},{id:'dated',status:'active',createdAt:'2026-11-17',targetDate:'2026-11-25'}]).map(item=>item.id),['dated','undated']);
const readiness={total:4,passed:1,failed:1,blocked:0,skipped:0,untested:1,retest:0,stale:0,pending:1,ready:false,uncoveredRequirements:2};assert.deepEqual(readinessReasons(readiness),['1 failed','1 awaiting review','1 untested','2 requirements need evidence']);assert(!readinessReasons({...readiness,failed:0,untested:0,pending:0,uncoveredRequirements:0}).some(value=>value.includes('passing')),'an unready result must never be described as passing');
assert.deepEqual(queueState([{isPending:false,isError:true}]),{loading:false,unavailable:true,partial:false},'failed loads cannot become empty/zero success states');assert.deepEqual(queueState([{isPending:false,isError:false,data:[]},{isPending:false,isError:true}]),{loading:false,unavailable:true,partial:true});assert.deepEqual(queueState([{isPending:true,isError:false}]),{loading:true,unavailable:false,partial:false});
const options=dashboardHomeQueries('workspace-a','me'),other=dashboardHomeQueries('workspace-b','me'),signedOut=dashboardHomeQueries('','');assert.notDeepEqual(options.open.queryKey,other.open.queryKey);assert(options.open.queryKey.includes('me'));assert.equal(signedOut.open.enabled,false);assert.equal(signedOut.visual.enabled,false);assert(options.active.every(query=>query.enabled&&query.refetchInterval===15000));
const originalFetch=globalThis.fetch,calls=[];globalThis.fetch=async input=>{calls.push(String(input));return Response.json({items:[]});};
try{await options.open.queryFn();await options.acknowledged.queryFn();await options.visual.queryFn();for(const query of options.active)await query.queryFn();await dashboardReleaseQuery('workspace-a','release/id').queryFn();assert(calls.some(url=>url.includes('status=open')&&url.includes('mine=true')));assert(calls.some(url=>url.includes('status=acknowledged')&&url.includes('mine=true')));for(const status of ['running','pending','preparing'])assert(calls.some(url=>url.includes('status='+status)));assert(calls.includes('/api/releases/release%2Fid'));}finally{globalThis.fetch=originalFetch;}
const now=Date.now;Date.now=()=>Date.parse('2026-11-18T12:00:00Z');try{assert.equal(relativeTime('invalid'),'Time unavailable');assert.equal(relativeTime('2026-11-18T11:00:00Z'),'1h ago');assert.equal(relativeTime('2026-11-19T11:00:00Z'),'Just now');}finally{Date.now=now;}
console.log('Dashboard home passed: scoped/personal unresolved queues, independent unavailable states, active run deduplication/order, bounded release checks, truthful readiness summaries and existing API filters. No network or database writes.');
