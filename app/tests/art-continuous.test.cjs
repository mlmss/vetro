'use strict';
const assert=require('assert').strict, fs=require('fs'), os=require('os'), path=require('path');
const {Recovery,READ,GUARD}=require('../service/art-wake.js');
const {SLEEP}=require('../service/art-night.js');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-continuous-'));
const file=path.join(dir,'settings.json');
const awake={exit_code:0,stdout:'[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.art-app\n[memory] memory/pm/state = Int32: 1\ns "fullpower"\ni 4\ni 1\ns "lcdon"'};
const asleep={exit_code:0,stdout:awake.stdout.replace('Int32: 1','Int32: 4').replace('fullpower','lowpower').replace('i 1\ns "lcdon"','i 0\ns "suspend"')};
const other={...awake,stdout:awake.stdout.replace('org.tizen.art-app','org.tizen.tv-viewer')};
let now=0,native=awake,commands=[],root=true;
const night={enabled:true,threshold:2,delaySeconds:60};
function setup(){
 const r=new Recovery({file,now:()=>now,execute:async cmd=>{commands.push(cmd);return cmd===READ?native:{exit_code:0,stdout:'i 0'};},inventory:async()=>[{selectable:true,node:'/dev/input/event1'}],available:()=>root,ready:()=>true,makeBridge:()=>{let on=false;return {status:()=>({policy:{connected:on}}),start:async()=>{on=true;},stop:()=>{on=false;}};}});
 r.schedule=()=>{};r.listen=async()=>{r.sensorEpoch++;r.socket={destroyed:false,destroy(){this.destroyed=true;}};r.sample={motion:1,light:4,at:now};};return r;
}
async function tick(r,t,state,light=4){now=t;native=state;if(r.sample)r.sample={motion:1,light,at:now};await r.tick();while(r.reading)await new Promise(x=>setImmediate(x));}
(async()=>{
 let r=setup();
 assert.equal(r.saved,null);await r.resumeSaved();assert.equal(commands.length,0);
 await r.start(0,false,true,night,true);assert.equal(r.until,Infinity);assert.equal(r.saved.threshold,0);
 await tick(r,0,awake);await tick(r,5000,awake);assert(r.gate.armed);
 // Past old time and key limits: re-arm, then wake once, even in darkness.
 r.sent=24;await tick(r,13*3600000,awake);await tick(r,13*3600000+1000,asleep,0);await tick(r,13*3600000+6000,asleep,0);
 assert(r.enabled);assert.equal(r.sent,25);assert.equal(commands.filter(x=>x===GUARD).length,1);
 await tick(r,13*3600000+7000,awake);await tick(r,13*3600000+12000,awake);assert(r.gate.armed);
 // Manual off cannot trigger a wake despite motion in full darkness.
 r.power({code:116,action:'down'});assert(r.physicalPause);
 let t=now;await tick(r,t+1000,asleep,0);await tick(r,t+20000,asleep,0);
 assert.equal(commands.filter(x=>x===GUARD).length,1);assert(r.physicalPause);
 // A manual return to Art re-arms, including a direct HDMI -> Art transition.
 await tick(r,t+21000,other);r.power({code:116,action:'down'});await tick(r,t+22000,awake);await tick(r,t+27000,awake);
 assert(!r.physicalPause);assert(r.gate.armed);
 // Manual disable of night mode survives restart; clean service stop keeps preference.
 r.disableNight();assert(!r.saved.night.enabled);r.stop('Service stopped',true);
 r=setup();assert(r.saved);assert(!r.saved.night.enabled);native=asleep;await r.resumeSaved();assert(!r.enabled);assert(!r.gate.armed);
 native=awake;await r.resumeSaved();assert(r.enabled);assert(r.continuous);assert(!r.gate.armed);assert.equal(commands.filter(x=>x===GUARD).length,1);
 // Fault stop is persistent, and there is no automatic command retry.
 r.finishWakeAttempt({exit_code:1});assert(!r.enabled);assert.equal(r.saved,null);r=setup();assert.equal(r.saved,null);
 await r.start(0,false,true,night,true);r.stop();r=setup();assert.equal(r.saved,null);
 // Trials still keep their original limit.
 await r.start(3,false,true,night);assert(Number.isFinite(r.until));r.sent=23;r.finishWakeAttempt({exit_code:0});assert(!r.enabled);
 assert.equal(commands.filter(x=>x===SLEEP).length,0);
 console.log('Continuous Art: unlimited duration/cycles, safe physical power pause, boot restore, persistent stop and legacy trial limits passed');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
