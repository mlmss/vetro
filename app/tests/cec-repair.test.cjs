'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const {Repair,Gate,state,READ,REPAIR}=require('../service/cec-repair.js');
const sample=(app,src,power='1',text='SOURCE_TYPE_HDMI1')=>[
 '[memory] memory/appfw/current_fullscreen_appid = String: '+app,
 '[memory] memory/system/source_type = Int32: '+src,
 '[memory] memory/tvs/sourcetype = String: '+text,
 '[memory] memory/pm/state = Int32: '+power].join('\n');
const art=sample('org.tizen.art-app','-1'),hdmi=sample('org.tizen.tv-viewer','13'),other=sample('org.tizen.tv-viewer','13','1','SOURCE_TYPE_HDMI2');
assert.equal(state(art),'art');assert.equal(state(hdmi),'hdmi1');assert.equal(state(other),'other');
assert.equal(state(sample('org.tizen.art-app','-1','0')),'screen-not-on');assert.equal(state(''),'unknown');
let gate=new Gate();assert.equal(gate.sample('hdmi1'),false);assert.equal(gate.sample('art'),false);assert.equal(gate.sample('hdmi1'),true);assert.equal(gate.sample('hdmi1'),false);
for(const intermediate of ['unknown','other','screen-not-on']){gate=new Gate();gate.sample('art');gate.sample(intermediate);assert.equal(gate.sample('hdmi1'),false);}
assert.equal((REPAIR.match(/SetDeviceStreamPathByHdmiPort/g)||[]).length,1);
assert(!/SetReceiver|SetVolume|SetARC|SetEnable|SendKey/.test(REPAIR));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cec-'));
function script(name,content){const p=path.join(temp,name);fs.writeFileSync(p,content,{mode:0o700});return p;}
const buxton=script('buxton','#!/bin/sh\ncase "$3" in\n'+hdmi.split('\n').map(l=>' '+l.split(' ')[1]+') echo "'+l+'";;').join('\n')+'\nesac\n');
script('busctl',`#!/bin/sh
shift 6
case "$1" in
 IsEnable) echo 'i 1';;
 HasActiveSource) if [ -e "$MARK" ] || [ "$SCENARIO" = active ]; then echo 'i 1'; else echo 'i 0'; fi;;
 GetDeviceCount) echo 'ii 0 2';;
 GetDeviceName) if [ "$3" = 0 ]; then echo 'is 0 "Kodi"'; else echo 'is 0 "Nubert"'; fi;;
 GetDevicePortNum) if [ "$3" = 0 ] && [ "$SCENARIO" != wrongport ]; then echo 'ii 0 1'; else echo 'ii 0 3'; fi;;
 SetDeviceStreamPathByHdmiPort) [ "$3" = 1 ] || exit 1; touch "$MARK"; echo 'i 0';;
 GetActiveDeviceName) echo 'is 0 "Kodi"';;
 IsReceiverConnectedInARCPort) echo 'i 1';;
 *) exit 1;;
esac
`);
const mark=path.join(temp,'sent');
function shell(scenario){return cp.execFileSync('sh',['-c',REPAIR.replace('/usr/bin/buxton2ctl',buxton)],{encoding:'utf8',env:{...process.env,PATH:temp+':'+process.env.PATH,MARK:mark,SCENARIO:scenario}});}
(async()=>{
 try{
 assert.match(shell('active'),/SKIP\|active-source/);assert(!fs.existsSync(mark));
 assert.match(shell('wrongport'),/SKIP\|Kodi-not/);assert(!fs.existsSync(mark));
 const result=shell('normal');assert.match(result,/SENT\|i 0/);assert.match(result,/HAS\|i 1/);assert(fs.existsSync(mark));
 const responses=[art,hdmi,hdmi];let calls=[];
 const r=new Repair({file:path.join(temp,'config'),execute:async cmd=>{calls.push(cmd);return {exit_code:0,stdout:cmd===READ?responses.shift():result};}});
 r.schedule=()=>{};r.start();await r.tick();assert.equal(calls.length,0);
 r.save(true);await r.tick();await r.tick();await r.tick();assert.equal(calls.filter(c=>c===REPAIR).length,1);
 assert.equal(r.status().note,'Kodi CEC source verified');assert(r.status().last);
 r.save(false);await r.tick();assert.equal(calls.length,4);assert.equal(new Repair({file:r.file}).enabled,false);
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
 console.log('CEC repair tests passed');
})().catch(err=>{console.error(err);process.exitCode=1;});
