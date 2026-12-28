'use strict';
const assert=require('assert').strict, fs=require('fs'), os=require('os'), path=require('path');
const {Recovery,READ,GUARD}=require('../service/art-wake.js');
const {SLEEP}=require('../service/art-night.js');
const {History}=require('../service/art-wake-history.js');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-restart-'));
const awake={exit_code:0,stdout:'[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.art-app\n[memory] memory/pm/state = Int32: 1\ns "fullpower"\ni 4\ni 1\ns "lcdon"'};
const asleep={exit_code:0,stdout:awake.stdout.replace('Int32: 1','Int32: 4').replace('fullpower','lowpower').replace('i 1\ns "lcdon"','i 0\ns "suspend"')};
const other={...asleep,stdout:asleep.stdout.replace('org.tizen.art-app','com.samsung.tv.csfs')};
let now=0,wall=Date.UTC(2026,0,1),native=awake,commands=[];
const night={enabled:true,threshold:1,delaySeconds:15};
function setup(file,boot,fail=false){
 const r=new Recovery({file:path.join(dir,file),bootId:boot,wallClock:()=>wall+now,now:()=>now,execute:async(cmd,timeout,guard)=>{if(guard&&!guard())throw Error('guard cancelled');commands.push(cmd);return cmd===READ?native:{exit_code:0,stdout:'i 0'};},inventory:async()=>[{selectable:true,node:'/dev/input/event1'}],available:()=>true,ready:()=>true,makeBridge:()=>{let on=false;return {status:()=>({policy:{connected:on}}),start:async()=>{on=true;},stop:()=>{on=false;}};}});
 r.schedule=()=>{};r.listen=async()=>{r.sensorEpoch++;r.socket={destroyed:false,destroy(){this.destroyed=true;}};r.sample={motion:1,light:4,at:now};if(fail)r.power({code:116,action:'down'});};return r;
}
async function tick(r,t,state,light=0,motion=0){now=t;native=state;if(r.sample)r.sample={motion,light,at:now};await r.tick();while(r.reading)await new Promise(x=>setImmediate(x));}
async function nightSleep(file,opt=true,confirm=true){
 now=0;native=awake;commands=[];let r=setup(file,'boot-A');
 await r.start(0,false,true,night,true,false,opt);
 await tick(r,0,awake);await tick(r,5000,awake);
 for(let t=6000;t<=21000;t+=1000)await tick(r,t,awake);
 assert.equal(commands.filter(x=>x===SLEEP).length,1);
 if(confirm)await tick(r,22000,asleep);
 return r;
}
(async()=>{
 let r=await nightSleep('good');assert(r.status().nightCheckpoint);assert(r.status().wakeHistory.some(e=>e.event.includes('confirmed and saved')));
 // Reboot with a verified automatic night checkpoint. Fresh reads, passive observers,
 // sensor freshness and one ordinary guarded wake still required.
 now=36000000;native=asleep;let s=setup('good','boot-B');await s.resumeSaved();assert(s.enabled&&s.gate.armed);assert(!s.status().nightCheckpoint);assert.equal(commands.filter(x=>x===GUARD).length,0);
 await tick(s,now+1000,asleep,5,1);await tick(s,now+5000,asleep,5,1);assert.equal(commands.filter(x=>x===GUARD).length,1);
 await tick(s,now+1000,awake,5,1);assert.equal(s.wakeConfirmations,1);
 // A second reboot has no reusable checkpoint.
 native=asleep;let c=setup('good','boot-C');await c.resumeSaved();assert(!c.enabled);
 // Physical power invalidates persisted provenance.
 r=await nightSleep('manual');r.power({code:116,action:'down'});assert(!r.status().nightCheckpoint);
 native=asleep;s=setup('manual','boot-B');await s.resumeSaved();assert(!s.enabled);
 // Legacy/default off, same boot, unconfirmed command, other app, stale and corrupt records fail closed.
 await nightSleep('optout',false);native=asleep;s=setup('optout','boot-B');await s.resumeSaved();assert(!s.enabled);
 await nightSleep('same');native=asleep;s=setup('same','boot-A');await s.resumeSaved();assert(!s.enabled);
 await nightSleep('unconfirmed',true,false);native=asleep;s=setup('unconfirmed','boot-B');await s.resumeSaved();assert(!s.enabled);
 await nightSleep('other');native=other;s=setup('other','boot-B');await s.resumeSaved();assert(!s.enabled);native=asleep;await s.resumeSaved();assert(!s.enabled);
 await nightSleep('stale');now+=25*3600000;native=asleep;s=setup('stale','boot-B');await s.resumeSaved();assert(!s.enabled);
 await nightSleep('corrupt');fs.writeFileSync(path.join(dir,'corrupt.history.json'),'{');native=asleep;s=setup('corrupt','boot-B');await s.resumeSaved();assert(!s.enabled);
 await nightSleep('race');native=asleep;s=setup('race','boot-B',true);await s.resumeSaved();assert(!s.enabled);assert(!s.status().nightCheckpoint);
 // Bounded local log, no fabricated sensor/history events.
 const h=new History(path.join(dir,'history'),'b',()=>wall);for(let i=0;i<100;i++)h.event('event '+i);assert.equal(h.data.events.length,80);
 console.log('Night restart recovery: opt-in, confirmed sleep, single checkpoint, fresh observers, physical power, no same-boot/unknown/stale/corrupt recovery and bounded local log passed');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
