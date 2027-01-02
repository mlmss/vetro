'use strict';
const assert=require('assert').strict,fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');
const power=require('../service/art-power.js'),{MqttBridge}=require('../service/mqtt-bridge.js');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-art-power-'));
const state=path.join(dir,'state'),log=path.join(dir,'log');
function script(name,source){const p=path.join(dir,name);fs.writeFileSync(p,'#!/bin/sh\n'+source+'\n',{mode:0o700});return p;}
const buxton=script('buxton2ctl',`
s=$(cat "$MOCK_STATE")
case "$3" in
 memory/appfw/current_fullscreen_appid) if [ "$s" = other ] || [ "$s" = tv ]; then echo '[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.tv-viewer'; else echo '[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.art-app'; fi ;;
 memory/pm/state) if [ "$s" = awake ] || [ "$s" = other ] || [ "$s" = tv ]; then echo '[memory] memory/pm/state = Int32: 1'; else echo '[memory] memory/pm/state = Int32: 4'; fi ;;
 *) exit 1 ;;
esac`);
const key=script('input_keyevent',`echo key >> "$MOCK_LOG"
case "$(cat "$MOCK_STATE")" in
 deep) echo tv > "$MOCK_STATE" ;;
 stuck) ;;
 *) echo awake > "$MOCK_STATE" ;;
esac
[ -z "$MOCK_KEY_EXIT" ] || exit "$MOCK_KEY_EXIT"`);
script('sleep','exit 0');
script('busctl',`
s=$(cat "$MOCK_STATE")
case "$*" in
 *GetAmbientMode) if [ "$s" = awake ]; then echo 's "fullpower"'; elif [ "$s" = tv ]; then echo 's "off"'; else echo 's "lowpower"'; fi ;;
 *GetAmbientType) if [ "$s" = deep ] || [ "$s" = tv ]; then echo 'i 0'; else echo 'i 4'; fi ;;
 *GetScreenState) if [ "$s" = awake ] || [ "$s" = tv ]; then echo 'i 1'; else echo 'i 0'; fi ;;
 *GetState) if [ "$s" = awake ] || [ "$s" = tv ]; then echo 's "lcdon"'; else echo 's "suspend"'; fi ;;
 *'PowerOff i 1073741863') [ "$s" = awake ] || exit 1; echo off >> "$MOCK_LOG"; echo asleep > "$MOCK_STATE"; echo 'i 0' ;;
 *) exit 1 ;;
esac`);
function init(start){fs.writeFileSync(state,start);fs.writeFileSync(log,'');}
function actual(cmd,keyExit){
 const shell=cmd.replace(/\/usr\/bin\/buxton2ctl/g,buxton).replace(/\/usr\/bin\/input_keyevent/g,key);
 const r=cp.spawnSync('sh',['-c',shell],{encoding:'utf8',env:{...process.env,PATH:dir+':'+process.env.PATH,MOCK_STATE:state,MOCK_LOG:log,MOCK_KEY_EXIT:keyExit||''}});
 return {exit_code:r.status,stdout:r.stdout,stderr:r.stderr};
}
function actions(){return fs.readFileSync(log,'utf8').trim().split(/\n/).filter(Boolean);}
function shellTest(cmd,start,expected,exit){init(start);const r=actual(cmd);assert.equal(r.exit_code,exit,r.stdout+' '+r.stderr);assert.deepEqual(actions(),expected);}
const instant=()=>Promise.resolve();
(async()=>{
 try{
  shellTest(power.ON,'awake',[],0);
  shellTest(power.ON,'asleep',['key'],0);
  shellTest(power.OFF,'awake',['off'],0);
  shellTest(power.OFF,'asleep',[],3);
  shellTest(power.CHECK,'stuck',[],3);
  shellTest(power.ON,'deep',[],3);
  shellTest(power.ON,'other',[],3);
  shellTest(power.ON_DEEP,'deep',['key'],0);
  shellTest(power.ON_DEEP,'tv',[],3);
  shellTest(power.ON_DEEP,'asleep',[],3);
  shellTest(power.ENTER_ART,'tv',['key'],0);
  shellTest(power.ENTER_ART,'awake',[],0);
  shellTest(power.ENTER_ART,'other',[],3);
  shellTest(power.ENTER_ART,'deep',[],3);
  // Real shell mocks: long-off wake lands in TV, two stable snapshots, then Art.
  init('deep');const deepCalls=[];
  const deepOn=new power.Controller({delay:instant,execute:async cmd=>{deepCalls.push(cmd);return actual(cmd,'1');}});
  assert((await deepOn.run('on')).ok);
  assert.deepEqual(actions(),['key','key']);
  assert.deepEqual(deepCalls,[power.ON,power.ON_DEEP,power.CHECK_DEEP_WAKE,power.CHECK_DEEP_WAKE,power.ENTER_ART,power.CHECK]);
  // If Art comes up directly, never send a second key.
  init('deep');const direct=new power.Controller({delay:instant,execute:async cmd=>{
   const r=actual(cmd);if(cmd===power.ON_DEEP)fs.writeFileSync(state,'awake');return r;
  }});
  assert((await direct.run('on')).ok);assert.deepEqual(actions(),['key']);
  // TV snapshot fluctuates; second step must not run.
  init('deep');let reads=0;
  const unstable=new power.Controller({delay:instant,execute:async cmd=>{
   if(cmd===power.CHECK_DEEP_WAKE)fs.writeFileSync(state,++reads%2?'tv':'deep');
   return actual(cmd);
  }});
  await assert.rejects(unstable.run('on'),/no further power action/);assert.deepEqual(actions(),['key']);assert.equal(reads,12);
  // A state change between confirmation and dispatch must be checked in the shell.
  init('deep');const changed=new power.Controller({delay:instant,execute:async cmd=>{
   if(cmd===power.ENTER_ART)fs.writeFileSync(state,'other');
   return actual(cmd);
  }});
  await assert.rejects(changed.run('on'),/Art entry not sent/);assert.deepEqual(actions(),['key']);
  init('deep');const already=new power.Controller({delay:instant,execute:async cmd=>{
   if(cmd===power.ENTER_ART)fs.writeFileSync(state,'awake');return actual(cmd);
  }});
  assert((await already.run('on')).ok);assert.deepEqual(actions(),['key']);
  // No direct TV-to-Art fallback for a request beginning in TV or normal wake.
  init('tv');const tvStart=new power.Controller({delay:instant,execute:async cmd=>actual(cmd)});
  await assert.rejects(tvStart.run('on'),/no power action/);assert.deepEqual(actions(),[]);
  init('asleep');const unexpected=new power.Controller({delay:instant,execute:async cmd=>{
   const r=actual(cmd);if(cmd===power.ON)fs.writeFileSync(state,'tv');return r;
  }});
  await assert.rejects(unexpected.run('on'),/no further power action/);assert.deepEqual(actions(),['key']);
  // Root lost after each distinct key: only verify, never retry.
  init('deep');const disconnectedCalls=[];
  const deepDisconnect=new power.Controller({delay:instant,execute:async cmd=>{
   disconnectedCalls.push(cmd);const r=actual(cmd);
   if(cmd===power.ON_DEEP||cmd===power.ENTER_ART)throw Error('root disconnected');
   return r;
  }});
  assert((await deepDisconnect.run('on')).ok);assert.deepEqual(actions(),['key','key']);
  assert.deepEqual(disconnectedCalls,deepCalls);
  for(const action of ['on','off']){
   init('asleep');const called=[];
   const c=new power.Controller({delay:instant,execute:async cmd=>{called.push(cmd);return actual(cmd,'1');}});
   assert((await c.run(action)).ok);assert.deepEqual(actions(),action==='on'?['key']:['key','off']);
   assert.deepEqual(called,action==='on'?[power.ON,power.CHECK]:[power.ON,power.CHECK,power.OFF]);
  }
  init('awake');const immediate=new power.Controller({delay:()=>{throw Error('must not wait while awake');},execute:async cmd=>actual(cmd)});
  assert((await immediate.run('on')).ok);assert.deepEqual(actions(),[]);
  assert((await immediate.run('off')).ok);assert.deepEqual(actions(),['off']);
  // A root disconnect after the injected key must not prevent the independent OFF
  // request once root reconnects and Art has been confirmed awake.
  let online=true,waits=0,calls=[];
  const lost=new power.Controller({available:()=>online,delay:async ms=>{assert.equal(ms,5000);if(++waits===3)online=true;},execute:async(cmd,timeout,guard)=>{
   assert(guard());calls.push(cmd);
   if(cmd===power.ON){online=false;throw Error('root agent disconnected');}
   if(cmd===power.CHECK)return {exit_code:0,stdout:'ART_AWAKE_CONFIRMED'};
   return {exit_code:0,stdout:'ART_OFF_ACCEPTED'};
  }});
  assert((await lost.run('off')).ok);assert.equal(waits,3);assert.deepEqual(calls,[power.ON,power.CHECK,power.OFF]);
  // Explicit SIGTERM after key is handled by verification, never another key.
  calls=[];
  const interrupted=new power.Controller({delay:instant,execute:async cmd=>{calls.push(cmd);return cmd===power.ON?{exit_code:143,stdout:'ART_WAKE_DISPATCHING'}:{exit_code:0,stdout:'ART_AWAKE_CONFIRMED'};}});
  assert((await interrupted.run('on')).ok);assert.deepEqual(calls,[power.ON,power.CHECK]);
  init('stuck');const never=new power.Controller({delay:instant,execute:async cmd=>actual(cmd)});
  await assert.rejects(never.run('off'),/no further power action/);assert.deepEqual(actions(),['key']);assert(!never.busy);
  init('deep');const wrong=new power.Controller({delay:()=>{throw Error('wrong state must not wait');},execute:async cmd=>actual(cmd)});
  await assert.rejects(wrong.run('off'),/no power action/);assert.deepEqual(actions(),[]);
  let resolve,count=0;
  const c=new power.Controller({execute:cmd=>{count++;assert.equal(cmd,power.ON);return new Promise(r=>resolve=r);}});
  const pending=c.run('on');await Promise.resolve();await assert.rejects(c.run('off'),/busy/);resolve({exit_code:0,stdout:'ART_ALREADY_AWAKE'});assert((await pending).ok);assert.equal(count,1);assert(!c.busy);
  calls=[];
  const rejectedOff=new power.Controller({delay:instant,execute:async cmd=>{calls.push(cmd);return cmd===power.ON?{exit_code:0,stdout:'ART_ALREADY_AWAKE'}:{exit_code:143,stdout:'ART_OFF_DISPATCHING'};}});
  await assert.rejects(rejectedOff.run('off'),/not confirmed; no retry/);assert.deepEqual(calls,[power.ON,power.OFF]);
  const sent=[],bridge=new MqttBridge(()=>({}));bridge.connected=true;bridge.identity='tv';bridge.config={topicPrefix:'vetro'};bridge.availabilityTopic='vetro/tv/availability';bridge.client={publish:(...a)=>sent.push(a)};
  bridge._discover();const buttons=sent.filter(a=>a[0].startsWith('homeassistant/button/'));assert.equal(buttons.length,2);
  assert.deepEqual(buttons.map(a=>JSON.parse(a[1]).payload_press),['ON','OFF']);for(const b of buttons){const d=JSON.parse(b[1]);assert.equal(d.command_topic,bridge.artPowerCommandTopic());assert.equal(d.retain,false);assert(!d.state_topic);}
  const main=fs.readFileSync(path.join(__dirname,'../service/main.js'),'utf8');assert(!main.includes("require('./art-wake.js')"));assert(!main.includes('resumeSaved()'));assert(main.includes("if(m.topic===bridge.artPowerCommandTopic())"));
  console.log('Art power: actual shell guards, type4 and type0 wake paths, guarded TV-to-Art, no key retries, root reconnection, bounded confirmation, deliberate off, MQTT buttons and removal of automatic wake passed');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
