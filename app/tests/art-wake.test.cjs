'use strict';
const assert=require('assert').strict, {Gate,decode,GUARD,Recovery}=require('../service/art-wake.js');
const awake={exit_code:0,stdout:'[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.art-app\n[memory] memory/pm/state = Int32: 1\ns "fullpower"\ni 4\ni 1\ns "lcdon"\n'};
const asleep={exit_code:0,stdout:awake.stdout.replace('Int32: 1','Int32: 4').replace('fullpower','lowpower').replace('i 1\ns "lcdon"','i 0\ns "suspend"')};
assert.equal(decode(awake),'awake');assert.equal(decode(asleep),'asleep');assert.equal(decode({exit_code:0,stdout:''}),'unknown');
assert.equal(decode({...asleep,stdout:asleep.stdout.replace('org.tizen.art-app','com.samsung.tv.csfs')}),'other');
assert.equal(decode({...asleep,stdout:asleep.stdout.replace('i 4','i 3')}),'unknown');
assert.equal(decode({...asleep,stdout:asleep.stdout.replace('lowpower','fullpower')}),'transition');
assert.equal(decode({...awake,stdout:awake.stdout.replace('i 1\ns "lcdon"','i 0\ns "suspend"')}),'transition');
const allReadOk='VETRO_READ foreground exit=0\nVETRO_READ pm exit=0\nVETRO_READ ambient-mode exit=0\nVETRO_READ ambient-type exit=0\nVETRO_READ screen-state exit=0\nVETRO_READ display-state exit=0';
const standby={exit_code:0,stdout:asleep.stdout.replace('lowpower','fullpower').replace('suspend','standby'),stderr:allReadOk};
assert.equal(decode(standby),'standby');
assert.equal(decode({...standby,stderr:allReadOk.replace('screen-state exit=0','screen-state exit=1')}),'unknown');
assert.equal(decode({...standby,stderr:''}),'unknown');
assert.equal(decode({...standby,stdout:standby.stdout.replace('i 0','i 1')}),'unknown');
assert.equal(decode({...standby,stdout:standby.stdout.replace('fullpower','lowpower')}),'unknown');
const standbyEarly={...standby,stdout:standby.stdout.replace('Int32: 4','Int32: 1')};
assert.equal(decode(standbyEarly),'standby');
assert.equal(decode({...standbyEarly,stderr:''}),'unknown');
assert.equal(decode({...standbyEarly,stderr:allReadOk.replace('pm exit=0','pm exit=1')}),'unknown');
assert.equal(decode({...standbyEarly,stdout:standbyEarly.stdout.replace('Int32: 1','Int32: 0')}),'unknown');
function arm(){const g=new Gate();g.sample('awake',0,false);g.sample('awake',5000,false);assert(g.armed);return g;}
let g=new Gate();assert.equal(g.sample('asleep',0,true),false);assert.equal(g.sample('asleep',30000,true),false);
g=arm();assert.equal(g.sample('asleep',6000,true),false);assert.equal(g.sample('asleep',10999,true),false);assert.equal(g.sample('asleep',11000,true),true);assert.equal(g.sample('asleep',20000,true),false);
g=arm();g.sample('asleep',6000,true);g.sample('asleep',9000,false);assert.equal(g.sample('asleep',11000,true),false);assert.equal(g.sample('asleep',16000,true),true);
g=arm();g.power(5500);g.sample('asleep',6000,true);assert.equal(g.sample('asleep',15000,true),false);g.power(16000);g.sample('awake',17000,false);g.sample('awake',22000,false);assert(g.armed);
g=arm();g.power(5500);g.sample('awake',12000,false);g.sample('awake',18000,false);assert(!g.armed);g.sample('asleep',19000,true);assert.equal(g.sample('asleep',25000,true),false);
g=arm();assert.equal(g.sample('transition',6000,true),false);assert(g.armed);assert.equal(g.sample('transition',10000,true),false);assert(g.armed);assert.equal(g.sample('asleep',12000,true),false);assert.equal(g.sample('asleep',17000,true),true);
g=arm();g.sample('transition',6000,true);g.power(7000);g.sample('asleep',8000,true);assert.equal(g.sample('asleep',15000,true),false);
g=arm();g.power(5500);g.sample('transition',6000,true);g.sample('asleep',8000,true);assert.equal(g.sample('asleep',15000,true),false);
g=arm();g.sample('transition',6000,true);g.sample('asleep',22000,true);assert.equal(g.sample('asleep',30000,true),false);
g=arm();g.sample('transition',6000,true);g.sample('other',7000,true);g.sample('asleep',8000,true);assert.equal(g.sample('asleep',15000,true),false);
g=arm();g.sample('transition',6000,true);g.sample('unknown',7000,true);g.sample('asleep',8000,true);assert.equal(g.sample('asleep',15000,true),false);
g=arm();g.sample('unknown',6000,true);assert.equal(g.sample('asleep',12000,true),false);
g=arm();g.sample('asleep',6000,true);assert.equal(g.sample('awake',11000,true),false);
// Exact December 29 native motion timer trace: PM1 standby for 1 s,
 // PM4 standby for 16 s, then ordinary Art sleep. No power during either
 // standby; existing arm and motion dwell survive the known transition.
 g=arm();assert(!g.sample(decode(standbyEarly),6000,true));assert(g.armed);
 assert(!g.sample(decode(standby),7000,true));assert(g.armed);
 assert(!g.sample(decode(asleep),23000,true));assert(g.armed);
 assert(!g.sample(decode(asleep),27999,true));assert(g.sample(decode(asleep),28000,true));
 g=arm();g.sample(decode(standbyEarly),6000,true);g.power(6500);
 g.sample(decode(standby),7000,true);assert(!g.sample(decode(asleep),23000,true));assert(!g.sample(decode(asleep),29000,true));
 g=arm();g.sample(decode(standbyEarly),6000,true);g.sample(decode(standby),35000,true);
 assert(!g.sample(decode(asleep),36001,true));assert(!g.sample(decode(asleep),42000,true));
 // Replay the measured ~17-second standby interval. No wake before complete sleep + 5 s.
g=arm();for(let n=6000;n<=22000;n+=1000){assert.equal(g.sample('standby',n,true),false);assert(g.armed);}
assert.equal(g.sample('asleep',23133,true),false);assert.equal(g.sample('asleep',28132,true),false);assert.equal(g.sample('asleep',28133,true),true);
g=arm();g.sample('standby',6000,true);g.power(10000);g.sample('standby',22000,true);g.sample('asleep',23133,true);assert.equal(g.sample('asleep',30000,true),false);
g=arm();g.power(5500);g.sample('standby',6000,true);g.sample('asleep',23133,true);assert.equal(g.sample('asleep',30000,true),false);
g=arm();g.sample('standby',6000,true);g.sample('transition',20000,true);g.sample('standby',35000,true);g.sample('asleep',36001,true);assert.equal(g.sample('asleep',43000,true),false);
g=arm();g.sample('transition',6000,true);g.sample('standby',21001,true);g.sample('asleep',23000,true);assert.equal(g.sample('asleep',30000,true),false);
g=arm();g.sample('standby',6000,true);g.sample('unknown',10000,true);g.sample('asleep',22000,true);assert.equal(g.sample('asleep',28000,true),false);
assert.equal((GUARD.match(/input_keyevent/g)||[]).length,1);assert.doesNotMatch(GUARD,/standby/);assert.match(GUARD,/GetAmbientMode/);assert.match(GUARD,/GetScreenState/);assert.doesNotMatch(GUARD,/ChangeAmbientMode|ChangeState|reboot/i);
let now=0;let availability=true;
const r=new Recovery({execute:()=>assert.fail('disabled must not execute'),inventory:()=>assert.fail(),available:()=>availability,ready:()=>true,now:()=>now});
assert.equal(r.status().enabled,false);r.tick();assert.equal(r.status().sent,0);
r.recordState(awake,'awake');
r.recordState(awake,'awake');
assert.equal(r.status().nativeTrace.length,1);
assert.equal(r.status().nativeTrace[0].count,2);
const failed={exit_code:1,timed_out:false,stdout:'partial',stderr:'VETRO_READ screen-state exit=1'};
r.recordState(failed,'unknown');
assert.equal(r.status().lastUnknown.stderr,failed.stderr);
for(let i=0;i<20;i++)r.recordState({...awake,stdout:String(i)},'awake');
assert.equal(r.status().nativeTrace.length,12);
assert.equal(r.status().lastUnknown.stdout,'partial');
r.stop();assert.equal(r.status().lastUnknown.exit,1);
r.recordState({stdout:'x'.repeat(5000),stderr:'y'.repeat(5000)},'unknown');
assert(r.status().lastUnknown.stdout.length<2100);
assert(r.status().lastUnknown.stderr.length<2100);
assert.match(require('../service/art-wake.js').READ,/VETRO_READ/);
assert.doesNotMatch(GUARD,/VETRO_READ/);
// Day mode: one command, no second attempt without a fully confirmed awake interval.
const day=new Recovery({execute:()=>assert.fail(),inventory:()=>assert.fail(),available:()=>true,ready:()=>true,now:()=>now});
day.enabled=true;day.daily=true;day.finishWakeAttempt({exit_code:0});assert.equal(day.sent,1);
assert(day.checkAwaiting('asleep'));assert(day.checkAwaiting('standby'));assert.equal(day.sent,1);
now=1000;assert(day.checkAwaiting('awake'));assert.equal(day.awaitingWake,null);assert(!day.gate.armed);
day.gate.sample('awake',6000,false);assert(day.gate.armed);
day.gate.sample('asleep',7000,true);assert(day.gate.sample('asleep',12000,true));
day.finishWakeAttempt({exit_code:0});assert.equal(day.sent,2);
day.power({code:116,action:'down'});assert(!day.enabled);assert.equal(day.sent,2);
day.enabled=true;day.daily=true;day.finishWakeAttempt({exit_code:0});now=32000;assert(day.checkAwaiting('asleep'));assert(!day.enabled);
const ps=require('../service/art-wake.js').photoState;
assert.equal(ps(awake),'art-awake');assert.equal(ps(asleep),'art-asleep');assert.equal(ps(standby),'art-asleep');
assert.equal(ps({...asleep,stdout:asleep.stdout.replace('org.tizen.art-app','com.samsung.tv.csfs')}),'unknown');
assert.equal(ps({...awake,stdout:awake.stdout.replace('org.tizen.art-app','org.tizen.tv-viewer')}),'other');
// Root loss: leave passive listeners open, discard motion dwell, preserve only
// confirmed armed sleep, and never retry an uncertain dispatched key.
let root=true,passive=true,permitted=true,commands=0,clock=10000,inventoryChecks=0;
const rec=new Recovery({execute:async(cmd)=>{commands++;return asleep;},inventory:async()=>{inventoryChecks++;return [{node:'/dev/input/event1',selectable:true}];},available:()=>root&&permitted,rootConnected:()=>root,permitted:()=>permitted,ready:()=>true,now:()=>clock});
rec.enabled=true;rec.daily=true;rec.until=999999;rec.gate=arm();rec.gate.sample('asleep',6000,true);
rec.nodes='/dev/input/event1';rec.remotes=[{status:()=>({policy:{connected:passive}}),stop:()=>{}}];rec.socket={destroyed:false,destroy:()=>{}};rec.sample={motion:1,light:6,at:clock};rec.schedule=()=>{};
root=false;rec.tick();assert(rec.enabled);assert(rec.status().waitingForRoot);assert(rec.gate.armed);assert.equal(rec.gate.waitSince,null);assert.equal(commands,0);
clock+=1000;rec.sample.at=clock;root=true;rec.tick();
async function finishReconnectTests(){
 while(rec.reading)await new Promise(r=>setImmediate(r));
 assert.equal(inventoryChecks,1);assert.equal(rec.status().reconnects,1);assert(!rec.status().waitingForRoot);assert.equal(commands,1);assert.equal(rec.sent,0);
 root=false;rec.tick();assert(rec.enabled);rec.power({code:116,action:'down'});assert(!rec.enabled);
 rec.enabled=true;rec.remotes=[{status:()=>({policy:{connected:passive}}),stop:()=>{}}];rec.socket={destroyed:false,destroy:()=>{}};rec.sample={motion:1,light:6,at:clock};rec.gate=arm();rec.gate.sample('asleep',6000,false);passive=false;rec.tick();assert(!rec.enabled);
 rec.enabled=true;passive=true;rec.remotes=[{status:()=>({policy:{connected:true}}),stop:()=>{}}];rec.socket={destroyed:false,destroy:()=>{}};rec.sample={motion:1,light:6,at:clock};rec.gate=arm();rec.gate.sample('asleep',6000,true);rec.gate.sample('asleep',11000,true);rec.pauseRoot();assert(!rec.enabled);
 console.log('Art wake gate, native trace, root transport recovery and day trial tests passed');
}
async function finishSensorTests(){
 let native=asleep,clock2=10000,cmds=[],inv=0,launches=0,root2=true,remote2=true;
 const s=new Recovery({execute:async(cmd)=>{cmds.push(cmd);return native;},inventory:async()=>{inv++;return [{node:'/dev/input/event1',selectable:true}];},available:()=>root2,rootConnected:()=>root2,permitted:()=>true,ready:()=>true,now:()=>clock2});
 const socket=()=>({destroyed:false,destroy(){this.destroyed=true;}});
 s.enabled=true;s.daily=true;s.until=999999;s.gate=arm();s.gate.sample('asleep',6000,true);
 s.nodes='/dev/input/event1';s.remotes=[{status:()=>({policy:{connected:remote2}}),stop:()=>{}}];s.socket=socket();s.sample={motion:1,light:6,at:clock2};s.schedule=()=>{};
 s.listen=async()=>{launches++;s.sensorEpoch++;s.socket=socket();s.sample={motion:1,light:6,at:clock2};};
 const tick=async()=>{s.tick();while(s.reading)await new Promise(r=>setImmediate(r));};
 s.sensorLost('Sensor stream closed');assert(s.enabled);assert(s.status().waitingForSensor);assert.equal(s.remotes.length,1);assert(!s.eligible());assert.equal(s.gate.waitSince,null);
 await tick();assert.equal(launches,0);assert.equal(cmds.length,1);assert.equal(s.sent,0);
 clock2+=3000;await tick();assert.equal(launches,1);assert.equal(s.sensorReconnects,1);assert(s.status().waitingForSensor);assert.equal(s.sent,0);
 clock2+=750;s.sample.at=clock2;await tick();assert(!s.status().waitingForSensor);assert.equal(s.sent,0);assert(inv>=1);
 // A known sent key can be confirmed using native state alone during sensor recovery.
 s.gate.attempted=true;s.finishWakeAttempt({exit_code:0});s.sensorLost('Sensor stream closed');native=awake;
 clock2+=750;await tick();assert.equal(s.awaitingWake,null);assert.equal(s.sent,1);assert(s.enabled);assert(!s.gate.armed);
 assert.equal(cmds.filter(c=>c===GUARD).length,0);
 s.power({code:116,action:'down'});assert(!s.enabled);
 // Authentication errors are not recoverable, and a disconnected remote cannot be bypassed.
 s.enabled=true;s.remotes=[{status:()=>({policy:{connected:false}}),stop:()=>{}}];s.sensorLost('Sensor stream closed');assert(!s.enabled);
 console.log('Sensor transport repair, native wake confirmation and physical power stop passed');
}
async function finishWakeRootTests(){
 let root3=true,remote3=true,clock3=10000,state3=asleep,cmds=[];
 const z=new Recovery({execute:async cmd=>{cmds.push(cmd);return state3;},inventory:async()=>[{node:'/dev/input/event1',selectable:true}],available:()=>root3,rootConnected:()=>root3,permitted:()=>true,ready:()=>true,now:()=>clock3});
 z.enabled=true;z.daily=true;z.until=999999;z.nodes='/dev/input/event1';
 const attach=()=>{z.remotes=[{status:()=>({policy:{connected:remote3}}),stop:()=>{}}];z.socket={destroyed:false,destroy(){this.destroyed=true;}};z.sample={motion:1,light:6,at:clock3};};
 attach();z.schedule=()=>{};z.gate=arm();z.gate.sample('asleep',6000,true);assert(z.gate.sample('asleep',11000,true));
 z.finishWakeAttempt({exit_code:0});assert.equal(z.sent,1);assert.equal(z.awaitingWake,40000);
 root3=false;z.tick();assert(z.enabled);assert(z.status().waitingForRoot);assert(z.status().awaitingWake);assert.equal(z.awaitingWake,100000);assert.equal(cmds.length,0);
 clock3=50000;z.sample.at=clock3;z.tick();assert(z.enabled);assert.equal(z.awaitingWake,100000);assert.equal(cmds.length,0);
 root3=true;state3=awake;z.tick();while(z.reading)await new Promise(r=>setImmediate(r));
 assert(z.enabled);assert.equal(z.sent,1);assert.equal(z.wakeConfirmations,1);assert.equal(z.awaitingWake,null);assert(!z.gate.armed);assert.equal(z.status().reconnects,1);
 assert.equal(cmds.filter(c=>c===GUARD).length,0);
 // A second acknowledged cycle cannot repeatedly extend its timeout.
 z.gate.attempted=true;z.finishWakeAttempt({exit_code:0});root3=false;z.tick();const deadline=z.awaitingWake;clock3+=10000;z.sample.at=clock3;z.tick();assert.equal(z.awaitingWake,deadline);
 z.power({code:116,action:'down'});assert(!z.enabled);
 z.enabled=true;attach();z.gate=arm();z.gate.sample('asleep',6000,true);z.gate.sample('asleep',11000,true);z.pauseRoot();assert(!z.enabled);
 z.enabled=true;attach();z.gate.attempted=true;z.finishWakeAttempt({exit_code:0});z.pauseRoot();clock3=z.awaitingWake+1;z.sample.at=clock3;z.tick();assert(!z.enabled);
 console.log('Acknowledged wake survives root transport loss without repeating a key');
}
async function finishRemoteTests(){
 let root4=true,clock4=10000,state4=asleep,cmds=[],inv=0,starts=0,sleepOnAttach=false;
 const rr=new Recovery({execute:async cmd=>{cmds.push(cmd);return state4;},inventory:async()=>{inv++;return [{node:'/dev/input/event1',selectable:true}];},available:()=>root4,rootConnected:()=>root4,permitted:()=>true,ready:()=>true,now:()=>clock4,makeBridge:(cb,hooks)=>{let online=false;return {status:()=>({policy:{connected:online}}),start:async()=>{starts++;online=true;if(sleepOnAttach)state4=asleep;},stop:()=>{online=false;},power:cb,lose:()=>hooks.onStop({reason:'closed'})};}});
 rr.enabled=true;rr.started=true;rr.daily=true;rr.until=999999;rr.schedule=()=>{};rr.gate=arm();rr.gate.sample('asleep',6000,true);rr.gate.sample('asleep',11000,true);rr.finishWakeAttempt({exit_code:0});
 await rr.connectRemotes(rr.gen,await rr.inventory());const old=rr.remotes[0];old.lose();
 assert(rr.enabled);assert(rr.status().waitingForRemote);assert(!rr.gate.armed);assert.equal(rr.remotes.length,0);assert.equal(rr.sent,1);
 root4=false;clock4+=3000;await rr.tick();assert.equal(cmds.length,0);assert.equal(starts,1);
 root4=true;await rr.tick();assert(rr.status().waitingForRemote);assert.equal(starts,1);assert.equal(cmds.filter(c=>c===GUARD).length,0);
 // Even after the acknowledgment deadline, sleeping state never restarts observers or sends power.
 clock4=100000;await rr.tick();assert(rr.enabled);assert(rr.status().waitingForRemote);assert.equal(rr.awaitingWake,null);assert.equal(starts,1);
 state4=awake;sleepOnAttach=true;clock4+=3000;await rr.tick();assert(rr.status().waitingForRemote);assert.equal(rr.remotes.length,0);assert.equal(starts,2);assert(!rr.gate.armed);
 state4=awake;sleepOnAttach=false;clock4+=3000;await rr.tick();assert(!rr.status().waitingForRemote);assert.equal(rr.remoteReconnects,1);assert.equal(starts,3);assert(!rr.gate.armed);assert.equal(rr.sent,1);
 old.lose();assert(!rr.status().waitingForRemote);assert.equal(rr.remotes.length,1);
 rr.remotes[0].power({code:116,action:'down'});assert(!rr.enabled);
 assert.equal(cmds.filter(c=>c===GUARD).length,0);
 console.log('Remote gap blocks all wake; restores observers only after awake Art verification');
}
finishReconnectTests().then(finishSensorTests).then(finishWakeRootTests).then(finishRemoteTests).catch(e=>{console.error(e);process.exitCode=1;});
