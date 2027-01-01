'use strict';
const assert=require('assert').strict,fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');
const power=require('../service/art-power.js'),{MqttBridge}=require('../service/mqtt-bridge.js');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-art-power-'));
const state=path.join(dir,'state'),log=path.join(dir,'log');
function script(name,source){const p=path.join(dir,name);fs.writeFileSync(p,'#!/bin/sh\n'+source+'\n',{mode:0o700});return p;}
const buxton=script('buxton2ctl',`
s=$(cat "$MOCK_STATE")
case "$3" in
 memory/appfw/current_fullscreen_appid) if [ "$s" = other ]; then echo '[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.tv-viewer'; else echo '[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.art-app'; fi ;;
 memory/pm/state) if [ "$s" = awake ] || [ "$s" = other ]; then echo '[memory] memory/pm/state = Int32: 1'; else echo '[memory] memory/pm/state = Int32: 4'; fi ;;
 *) exit 1 ;;
esac`);
const key=script('input_keyevent',`echo key >> "$MOCK_LOG"
[ "$(cat "$MOCK_STATE")" = stuck ] || echo awake > "$MOCK_STATE"`);
script('sleep','exit 0');
script('busctl',`
s=$(cat "$MOCK_STATE")
case "$*" in
 *GetAmbientMode) if [ "$s" = awake ]; then echo 's "fullpower"'; else echo 's "lowpower"'; fi ;;
 *GetAmbientType) if [ "$s" = deep ]; then echo 'i 0'; else echo 'i 4'; fi ;;
 *GetScreenState) if [ "$s" = awake ]; then echo 'i 1'; else echo 'i 0'; fi ;;
 *GetState) if [ "$s" = awake ]; then echo 's "lcdon"'; else echo 's "suspend"'; fi ;;
 *'PowerOff i 1073741863') [ "$s" = awake ] || exit 1; echo off >> "$MOCK_LOG"; echo asleep > "$MOCK_STATE"; echo 'i 0' ;;
 *) exit 1 ;;
esac`);
function run(cmd,start,expected,exit){
 fs.writeFileSync(state,start);fs.writeFileSync(log,'');
 const shell=cmd.replace(/\/usr\/bin\/buxton2ctl/g,buxton).replace(/\/usr\/bin\/input_keyevent/g,key);
 const r=cp.spawnSync('sh',['-c',shell],{encoding:'utf8',env:{...process.env,PATH:dir+':'+process.env.PATH,MOCK_STATE:state,MOCK_LOG:log}});
 assert.equal(r.status,exit,r.stdout+' '+r.stderr);assert.deepEqual(fs.readFileSync(log,'utf8').trim().split(/\n/).filter(Boolean),expected);
}
(async()=>{
 try{
  run(power.ON,'awake',[],0);
  run(power.ON,'asleep',['key'],0);
  run(power.OFF,'awake',['off'],0);
  run(power.OFF,'asleep',['key','off'],0);
  run(power.OFF,'stuck',['key'],5);
  run(power.ON,'deep',[],3);
  run(power.OFF,'other',[],3);
  let resolve,calls=0;
  const c=new power.Controller({execute:(cmd,timeout,guard)=>{calls++;assert.equal(cmd,power.OFF);assert(guard());return new Promise(r=>resolve=r);}});
  const p=c.run('off');await Promise.resolve();await assert.rejects(c.run('on'),/busy/);resolve({exit_code:0,stdout:'ART_OFF_ACCEPTED\n'});assert((await p).ok);assert.equal(calls,1);assert(!c.busy);
  const bad=new power.Controller({execute:async()=>({exit_code:5,stdout:'ART_WAKE_UNCONFIRMED'})});await assert.rejects(bad.run('off'),/no second power action/);assert(!bad.busy);
  const sent=[],bridge=new MqttBridge(()=>({}));bridge.connected=true;bridge.identity='tv';bridge.config={topicPrefix:'vetro'};bridge.availabilityTopic='vetro/tv/availability';bridge.client={publish:(...a)=>sent.push(a)};
  bridge._discover();const buttons=sent.filter(a=>a[0].startsWith('homeassistant/button/'));assert.equal(buttons.length,2);
  assert.deepEqual(buttons.map(a=>JSON.parse(a[1]).payload_press),['ON','OFF']);for(const b of buttons){const d=JSON.parse(b[1]);assert.equal(d.command_topic,bridge.artPowerCommandTopic());assert.equal(d.retain,false);assert(!d.state_topic);}
  const main=fs.readFileSync(path.join(__dirname,'../service/main.js'),'utf8');assert(!main.includes("require('./art-wake.js')"));assert(!main.includes('resumeSaved()'));assert(main.includes("if(m.topic===bridge.artPowerCommandTopic())"));
  console.log('Art power: actual shell guards, one wake, fixed delay, deliberate off, interruption refusal, MQTT buttons and removal of automatic wake passed');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
