'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const {Repair,Gate,state,READ,REPAIR,FAST_REPAIR,VERIFY}=require('../service/cec-repair.js');
const sample=(app,src,power='1',text='SOURCE_TYPE_HDMI1')=>[
 '[memory] memory/appfw/current_fullscreen_appid = String: '+app,
 '[memory] memory/system/source_type = Int32: '+src,
 '[memory] memory/tvs/sourcetype = String: '+text,
 '[memory] memory/pm/state = Int32: '+power].join('\n');
const art=sample('org.tizen.art-app','-1'),hdmi=sample('org.tizen.tv-viewer','13'),other=sample('org.tizen.tv-viewer','13','1','SOURCE_TYPE_HDMI2');
assert.equal(state(art),'art');assert.equal(state(hdmi),'hdmi1');assert.equal(state(other),'other');
assert.equal(state(sample('org.tizen.art-app','-1','0')),'screen-not-on');assert.equal(state(sample('org.tizen.art-app','-1','4')),'screen-not-on');assert.equal(state(''),'unknown');
let gate=new Gate();assert.equal(gate.sample('hdmi1'),true);assert.equal(gate.sample('art'),false);assert.equal(gate.sample('hdmi1'),true);assert.equal(gate.sample('hdmi1'),false);
for(const intermediate of ['unknown','other','screen-not-on']){gate=new Gate();gate.sample('art');gate.sample(intermediate);assert.equal(gate.sample('hdmi1'),true);}
gate=new Gate();gate.sample('hdmi1');gate.sample('unknown');assert.equal(gate.sample('hdmi1'),false);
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
 GetDeviceCount) case "$SCENARIO" in empty) echo 'ii 0 0';; nubert|one-kodi) echo 'ii 0 1';; *) echo 'ii 0 2';; esac;;
 GetDeviceName) if [ "$3" = 0 ] && [ "$SCENARIO" != nubert ]; then echo 'is 0 "Kodi"'; else echo 'is 0 "Nubert"'; fi;;
 GetDevicePortNum) if [ "$3" = 0 ] && [ "$SCENARIO" != wrongport ]; then echo 'ii 0 1'; else echo 'ii 0 3'; fi;;
 SetDeviceStreamPathByHdmiPort) [ "$3" = 1 ] || exit 1; touch "$MARK"; echo 'i 0';;
 GetActiveDeviceName) echo 'is 0 "Kodi"';;
 IsReceiverConnectedInARCPort) if [ "$SCENARIO" = arc-wait ]; then echo 'i 0'; else echo 'i 1'; fi;;
 *) exit 1;;
esac
`);
const mark=path.join(temp,'sent');
function shell(scenario,command=REPAIR){return cp.execFileSync('sh',['-c',command.replace('/usr/bin/buxton2ctl',buxton)],{encoding:'utf8',env:{...process.env,PATH:temp+':'+process.env.PATH,MARK:mark,SCENARIO:scenario}});}
(async()=>{
 try{
 assert.match(shell('active'),/SKIP\|active-source/);assert(!fs.existsSync(mark));
 assert.match(shell('wrongport'),/WAIT\|Kodi-port-not-ready/);assert(!fs.existsSync(mark));
 assert.match(shell('empty'),/WAIT\|no-cec-devices/);assert(!fs.existsSync(mark));
 assert.match(shell('nubert'),/WAIT\|Kodi-not-listed/);assert(!fs.existsSync(mark));
 const noArc=shell('arc-wait');assert.match(noArc,/SENT\|i 0/);assert.match(noArc,/ARC\|i 0/);assert(fs.existsSync(mark));fs.unlinkSync(mark);
 assert.match(shell('one-kodi'),/SENT\|i 0/);fs.unlinkSync(mark);
 assert(!FAST_REPAIR.includes('GetDeviceCount'));assert(!VERIFY.includes('SetDeviceStreamPathByHdmiPort'));
 assert.match(shell('active',FAST_REPAIR),/SKIP\|active-source/);assert(!fs.existsSync(mark));
 assert.match(shell('empty',FAST_REPAIR),/SENT\|i 0/);assert(fs.existsSync(mark));fs.unlinkSync(mark);
 assert.match(shell('normal',VERIFY),/HAS\|i 0/);assert(!fs.existsSync(mark));
 const result=shell('normal');assert.match(result,/SENT\|i 0/);assert.match(result,/HAS\|i 1/);assert(fs.existsSync(mark));
 const responses=[art,hdmi,hdmi];let calls=[];
 const r=new Repair({file:path.join(temp,'config'),execute:async cmd=>{calls.push(cmd);return {exit_code:0,stdout:cmd===READ?responses.shift():result};}});
 r.schedule=()=>{};r.start();await r.tick();assert.equal(calls.length,0);
 r.save(true);await r.tick();await r.tick();await r.tick();assert.equal(calls.filter(c=>c===REPAIR).length,1);
 assert.equal(r.status().note,'Kodi CEC source verified');assert(r.status().last);
 r.save(false);await r.tick();assert.equal(calls.length,4);assert.equal(new Repair({file:r.file}).enabled,false);

 // Controller polls only read-only WAIT responses; no write on an expired window,
 // changed input, disabled feature, or an already active source.
 let now=0;
 function controller(label,states,results){
   const log=[];
   const c=new Repair({file:path.join(temp,label),now:()=>now,execute:async cmd=>{
      log.push(cmd);
      return {exit_code:0,stdout:cmd===READ?states.shift():results.shift()};
   }});
   c.schedule=()=>{};c.save(true);return {c,log};
 }
 const retry=controller('retry',[art,hdmi,hdmi,hdmi,hdmi],['WAIT|no-cec-devices','WAIT|Kodi-not-listed',result]);
 await retry.c.tick();await retry.c.tick();assert.match(retry.c.note,/no-cec-devices/);
 now+=3000;await retry.c.tick();assert.match(retry.c.note,/Kodi-not-listed/);
 now+=6000;await retry.c.tick();await retry.c.tick();assert.equal(retry.c.note,'Kodi CEC source verified');
 assert.equal(retry.log.filter(x=>x===REPAIR).length,3);assert.equal(retry.c.pending,null);
 const expired=controller('expired',[art,hdmi,hdmi],['WAIT|no-cec-devices']);
 await expired.c.tick();await expired.c.tick();now+=15001;await expired.c.tick();
 assert.equal(expired.log.filter(x=>x===REPAIR).length,1);assert.match(expired.c.note,/timeout/);
 const left=controller('left',[art,hdmi,other,hdmi],['WAIT|no-cec-devices','SKIP|active-source-present-or-unknown']);
 await left.c.tick();await left.c.tick();await left.c.tick();await left.c.tick();
 assert.equal(left.log.filter(x=>x===REPAIR).length,2);assert.equal(left.c.pending,null);
 const arcOff=controller('arc-off',[art,hdmi,hdmi],[noArc]);
 await arcOff.c.tick();await arcOff.c.tick();await arcOff.c.tick();
 assert.match(arcOff.c.note,/Kodi CEC source verified.*ARC not connected/);
 assert.equal(arcOff.log.filter(x=>x===REPAIR).length,1);
 const active=controller('active',[art,hdmi,hdmi],['SKIP|active-source-present-or-unknown']);
 await active.c.tick();await active.c.tick();await active.c.tick();
 assert.equal(active.log.filter(x=>x===REPAIR).length,1);

 const asleep=controller('asleep',[art,sample('org.tizen.art-app','-1','4'),art,art],[]);
 await asleep.c.tick();await asleep.c.tick();await asleep.c.tick();await asleep.c.tick();
 assert(asleep.log.every(x=>x===READ));assert.equal(asleep.c.pending,null);
 const early='SENT|i 0\nACTIVE|is 0 ""\nHAS|i 1\nARC|i 0';
 const blank='ACTIVE|is 0 ""\nHAS|i 1\nARC|i 0';
 const verified='ACTIVE|is 0 "Kodi"\nHAS|i 1\nARC|i 1';
 const fast=controller('fast',[art,hdmi,hdmi,hdmi,hdmi],[early,blank,verified]);
 fast.c.save(true,true);
 assert.equal(new Repair({file:fast.c.file}).fast,true);
 await fast.c.tick();await fast.c.tick();assert.match(fast.c.note,/waiting for Kodi source/);
 assert.equal(fast.log.filter(x=>x===FAST_REPAIR).length,1);
 await fast.c.tick();await fast.c.tick();await fast.c.tick();
 assert.equal(fast.log.filter(x=>x===FAST_REPAIR).length,1);
 assert.equal(fast.log.filter(x=>x===VERIFY).length,2);
 assert.equal(fast.log.filter(x=>x===REPAIR).length,0);
 assert.equal(fast.c.note,'Kodi CEC source verified');
 fast.c.save(true,false);assert.equal(new Repair({file:fast.c.file}).fast,false);
 const fastExpired=controller('fast-expired',[art,hdmi,hdmi],[early]);fastExpired.c.save(true,true);
 await fastExpired.c.tick();await fastExpired.c.tick();now+=15001;await fastExpired.c.tick();
 assert.match(fastExpired.c.note,/not verified before timeout/);
 assert.equal(fastExpired.log.filter(x=>x===FAST_REPAIR).length,1);
 assert.equal(fastExpired.log.filter(x=>x===VERIFY).length,0);
 // The launcher or another native source may be between Art and HDMI1.
 const home=controller('home',[art,other,hdmi,hdmi],['SENT|i 0\n'+verified]);home.c.save(true,true);
 await home.c.tick();await home.c.tick();await home.c.tick();await home.c.tick();
 assert.equal(home.log.filter(x=>x===FAST_REPAIR).length,1);
 assert.equal(home.c.note,'Kodi CEC source verified');
 const busy=controller('busy',[art,hdmi,hdmi],['SENT|i 0\n'+verified]);busy.c.save(true,true);
 await busy.c.tick();busy.c.ready=()=>false;await busy.c.tick();busy.c.ready=()=>true;
 await busy.c.tick();await busy.c.tick();assert.equal(busy.log.filter(x=>x===FAST_REPAIR).length,1);
 const startup=controller('startup',[hdmi,hdmi],['SKIP|active-source-present-or-unknown']);startup.c.save(true,true);
 await startup.c.tick();await startup.c.tick();assert.equal(startup.log.filter(x=>x===FAST_REPAIR).length,1);
 const gap=controller('gap',[hdmi,'',hdmi,hdmi],['SENT|i 0\n'+verified]);gap.c.save(true,true);
 await gap.c.tick();gap.c.connected=()=>false;await gap.c.tick();gap.c.connected=()=>true;
 await gap.c.tick();await gap.c.tick();await gap.c.tick();assert.equal(gap.log.filter(x=>x===FAST_REPAIR).length,1);
 const ambiguous=controller('ambiguous',[art,hdmi,hdmi],[]);ambiguous.c.save(true,true);
 const oldExecute=ambiguous.c.execute;ambiguous.c.execute=async cmd=>{if(cmd===FAST_REPAIR){ambiguous.log.push(cmd);throw Error('link lost during write');}return oldExecute(cmd);};
 await ambiguous.c.tick();await ambiguous.c.tick();await ambiguous.c.tick();assert.equal(ambiguous.log.filter(x=>x===FAST_REPAIR).length,1);
 const oldConfig=path.join(temp,'old-config');fs.writeFileSync(oldConfig,'{"enabled":true}');
 assert.equal(new Repair({file:oldConfig}).fast,false);
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
 console.log('CEC repair tests passed');
})().catch(err=>{console.error(err);process.exitCode=1;});
