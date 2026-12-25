'use strict';
const assert=require('assert').strict,fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');
const {Night,validate,SLEEP}=require('../service/art-night.js');
const {Recovery,READ,GUARD,Gate}=require('../service/art-wake.js');
const awake={exit_code:0,stdout:'[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.art-app\n[memory] memory/pm/state = Int32: 1\ns "fullpower"\ni 4\ni 1\ns "lcdon"\n'};
const asleep={exit_code:0,stdout:awake.stdout.replace('Int32: 1','Int32: 4').replace('fullpower','lowpower').replace('i 1\ns "lcdon"','i 0\ns "suspend"')};
const opt={enabled:true,threshold:2,delaySeconds:15};
assert.deepEqual(validate(),{enabled:false,threshold:2,delaySeconds:60});
assert.throws(()=>validate({enabled:true,threshold:2,delaySeconds:0}));assert.throws(()=>validate({enabled:true,threshold:NaN,delaySeconds:60}));
assert.equal(new Night().observe('awake',100000,0,true),false);
let n=new Night(opt);for(let t=0;t<15000;t+=1000)assert(!n.observe('awake',t,2,true));assert(n.observe('awake',15000,2,true));assert(!n.observe('awake',16000,2,true));
n.finish({exit_code:0,stdout:'i 0\n'},15001);assert.equal(n.sent,1);n.observe('asleep',20000,2,false);assert.equal(n.attempted,false);assert.match(n.note,/confirmed/);
n=new Night(opt);n.observe('awake',0,2,true);n.observe('awake',1000,3,true);assert(!n.observe('awake',16000,2,true));assert(!n.observe('awake',32000,2,true)); // elapsed gap is not continuous
n=new Night(opt);for(let t=0;t<14000;t+=1000)n.observe('awake',t,2,true);n.light(6);assert(!n.observe('awake',15000,2,true));n.observe('other',15500,2,false);assert(!n.observe('awake',30000,2,true));
n=new Night(opt);for(let t=0;t<=15000;t+=1000)n.observe('awake',t,2,true);n.finish({exit_code:0,stdout:'i -1'},15000);assert.equal(n.config.enabled,false);assert.equal(n.sent,0);assert(!n.observe('awake',50000,2,true));
assert.equal((SLEEP.match(/PowerOff i 1073741850/g)||[]).length,1);assert(!SLEEP.includes('input_keyevent'));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'night-'));const mark=path.join(temp,'sent');
const b=path.join(temp,'buxton');fs.writeFileSync(b,`#!/bin/sh
case "$3" in
 memory/appfw/current_fullscreen_appid) if [ "$TEST" = other ]; then echo '[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.tv-viewer';else echo '[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.art-app';fi;;
 memory/pm/state) if [ "$TEST" = asleep ]; then echo '[memory] memory/pm/state = Int32: 4';else echo '[memory] memory/pm/state = Int32: 1';fi;;
esac
`,{mode:0o700});
fs.writeFileSync(path.join(temp,'busctl'),`#!/bin/sh
shift 6
case "$1" in
 GetAmbientMode) echo 's "fullpower"';;
 GetAmbientType) echo 'i 4';;
 GetScreenState) echo 'i 1';;
 GetState) echo 's "lcdon"';;
 PowerOff) [ "$2 $3" = 'i 1073741850' ] || exit 1;touch "$MARK";echo 'i 0';;
 *) exit 1;;
esac`,{mode:0o700});
try{
 function shell(test){return cp.spawnSync('sh',['-c',SLEEP.replace('/usr/bin/buxton2ctl',b)],{encoding:'utf8',env:{...process.env,PATH:temp+':'+process.env.PATH,TEST:test,MARK:mark}});}
 assert.equal(shell('other').status,3);assert.equal(shell('asleep').status,3);assert(!fs.existsSync(mark));assert.equal(shell('awake').stdout.trim(),'i 0');assert(fs.existsSync(mark));
}finally{fs.rmSync(temp,{recursive:true,force:true});}
(async()=>{
 let clock=0,commands=[],native=awake,root=true,ready=true,light=2,dispatch=true;
 let r=new Recovery({now:()=>clock,execute:async(cmd,timeout,guard)=>{commands.push(cmd);if(cmd===SLEEP){if(!dispatch){r.sample.light=10;r.night.light(10);}return guard()?{exit_code:0,stdout:'i 0'}:{exit_code:3};}if(cmd===GUARD)return {exit_code:0};assert.equal(cmd,READ);return native;},inventory:async()=>[{node:'/dev/input/event1',selectable:true}],available:()=>root,rootConnected:()=>root,ready:()=>ready});
 function setup(){r.enabled=true;r.daily=true;r.dry=false;r.threshold=0;r.until=999999;r.night=new Night(opt);r.gate=new Gate();r.nextInventory=0;r.nodes='/dev/input/event1';r.remotes=[{status:()=>({policy:{connected:true}}),stop:()=>{}}];r.socket={destroyed:false,destroy:()=>{}};r.schedule=()=>{};r.sample={motion:1,light,at:clock};}
 async function tick(t){clock=t;r.sample={motion:1,light,at:clock};await r.tick();while(r.reading)await new Promise(r=>setImmediate(r));}
 setup();for(let t=0;t<20000;t+=1000)await tick(t);assert.equal(commands.filter(c=>c===SLEEP).length,0);await tick(20000);assert.equal(commands.filter(c=>c===SLEEP).length,1);assert.equal(r.night.sent,1);assert(r.enabled);await tick(21000);assert.equal(commands.filter(c=>c===SLEEP).length,1);
 native=asleep;for(let t=22000;t<=27000;t+=1000)await tick(t);assert.equal(commands.filter(c=>c===GUARD).length,1);assert.equal(r.sent,1);native=awake;await tick(28000);assert.equal(r.wakeConfirmations,1);
 r.power({code:116,action:'down'});assert(!r.enabled);assert(!r.night.config.enabled);
 commands=[];clock=0;native=awake;setup();dispatch=false;for(let t=0;t<=20000;t+=1000)await tick(t);assert.equal(commands.filter(c=>c===SLEEP).length,1);assert(!r.night.config.enabled);assert(r.enabled);assert.equal(r.night.sent,0);
 console.log('Night mode: continuous darkness, exact awake guard, single sleep request, normal wake, and manual power stop passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
