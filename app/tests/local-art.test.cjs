'use strict';
const assert=require('assert'), fs=require('fs'), os=require('os'), path=require('path');
const {Gate,Controller,config,photos,settings,Channel,localHost,maskedControl,hostClient,nativeState,selectVerified,shownEvent}=require('../service/local-art.js');
const on={event:'art_mode_changed',status:'on'},off={event:'art_mode_changed',status:'off'},fallback={event:'image_selected',content_id:'SAM-F9999',is_shown:'Yes'},own={event:'image_selected',content_id:'MY_F1234',is_shown:'Yes'};
let g=new Gate();
assert(!g.event(fallback,100));
assert(!g.event(on,100));assert(g.event(fallback,150));assert(!g.event(fallback,160));
assert(!g.event(on,170));assert(!g.event(fallback,180));
g.event(off,200);g.event(on,220);g.event({event:'go_to_standby'},230);assert(!g.event(fallback,240));
g.event(on,250);assert(!g.event(fallback,260));
g.event(off,300);g.event(on,320);assert(!g.event(own,330));assert(!g.event(fallback,340));
g.event(off,400);g.event(on,420);assert(!g.event(fallback,11000));
g.event(off,12000);g.event(on,12030);assert(!g.event({...fallback,is_shown:'No'},12040));
assert.throws(()=>config({enabled:true,photo:'SAM-F9999'}));
assert.deepStrictEqual(config({enabled:false,photo:''}),{enabled:false,photo:''});
assert.deepStrictEqual(photos({content_list:JSON.stringify([{content_id:'MY_F1234',category_id:'MY-C0002',width:3840,height:2160,matte_id:'none'},{content_id:'SAM-F9999',category_id:'MY-C0002'}])}),[{id:'MY_F1234',width:3840,height:2160,matte:'none'}]);
assert.deepStrictEqual(settings({data:'[{"item":"brightness_sensor_setting","value":"on"},{"item":"unrelated","value":"secret"}]'}),[{item:'brightness_sensor_setting',value:'on'}]);
const interfaces={lo:[{address:'127.0.0.1',internal:true}],eth0:[{address:'192.0.2.10',internal:false}],wlan0:[{address:'192.0.2.11',internal:false}]};
assert.equal(localHost('::ffff:192.0.2.11',interfaces),'192.0.2.11');
assert.equal(localHost('8.8.8.8',interfaces),'192.0.2.10');
assert.equal(localHost('8.8.8.8',{}),'127.0.0.1');
const close=maskedControl(8,Buffer.from([3,232]));
assert.equal(close[0],0x88);assert.equal(close[1],0x82);
assert.equal(close[6]^close[2],3);assert.equal(close[7]^close[3],232);
// Host identity is learned from each connect message, never from config.
const hostData={id:'client-1',clients:[{id:'art-host-2',isHost:true},{id:'client-1',isHost:false}]};
assert.deepStrictEqual(hostClient(hostData),{id:'art-host-2',reason:'found'});
assert.equal(hostClient({id:'client-1',clients:[{id:'client-1',isHost:true}]}).reason,'self');
assert.equal(hostClient({id:'client-1',clients:[]}).reason,'missing');
const ownHostData={id:'client-1',clients:[{id:'art-host-2',isHost:true},{id:'client-1',isHost:true}]};
assert.deepStrictEqual(hostClient(ownHostData),{id:'art-host-2',reason:'found-after-self-filter'});
assert.equal(hostClient({id:'client-1',clients:[{id:'a',isHost:true},{id:'b',isHost:true},{id:'client-1',isHost:true}]}).reason,'ambiguous-after-self-filter');
assert.equal(hostClient({id:'client-1',clients:[{id:'a',isHost:true},{id:'b',isHost:true}]}).reason,'ambiguous');
assert.equal(hostClient({id:'client-1',clients:[{id:'bad id',isHost:true}]}).reason,'invalid-id');
// Real message matching, without a network or credential.
let out=[];let ch=Object.create(Channel.prototype);ch.trace=[];ch.pending={id:'abc',ok:d=>out.push(d.value),no:()=>assert.fail(),timer:null};ch.event=d=>out.push(d.event);
ch.message({event:'d2d_service_message',data:JSON.stringify({event:'get_artmode_status',request_id:JSON.stringify({id:'abc'}),value:'on'})});assert.deepStrictEqual(out,['on','get_artmode_status']);assert(ch.trace.includes('reply:get_artmode_status:matched'));
(async()=>{
 let sender=Object.create(Channel.prototype);sender.trace=[];sender.wait=Promise.resolve();sender.event=()=>{};
 sender.message({event:'ms.channel.connect',data:ownHostData});
 assert.equal(sender.hostId,'art-host-2');assert(sender.trace.includes('host:found-after-self-filter'));assert(!sender.trace.includes('art-host-2'));
 sender.socket={write(frame){
   const off=(frame[1]&127)===126?4:2,mask=frame.slice(off,off+4),payload=Buffer.from(frame.slice(off+4));
   for(let i=0;i<payload.length;i++)payload[i]^=mask[i%4];
   const m=JSON.parse(payload.toString());assert.equal(m.params.to,'art-host-2');
   const d=JSON.parse(m.params.data);assert.equal(d.request,'get_artmode_status');
   sender.message({event:'d2d_service_message',data:JSON.stringify({event:d.request,request_id:JSON.stringify(d),value:'on'})});
 }};
 assert.equal((await sender.request('get_artmode_status')).value,'on');
 const event=(content_id,is_shown)=>({event:'image_selected',content_id,is_shown});
 assert(shownEvent(event('MY_F1234','Yes'),'MY_F1234'));assert(!shownEvent(event('MY_F0000','Yes'),'MY_F1234'));assert(!shownEvent(event('MY_F1234','No'),'MY_F1234'));
 sender.socket={write(){
   sender.message({event:'d2d_service_message',data:JSON.stringify(event('MY_F0000','Yes'))});assert(sender.pending);
   sender.message({event:'d2d_service_message',data:JSON.stringify(event('MY_F1234','No'))});assert(sender.pending);
   sender.message({event:'d2d_service_message',data:JSON.stringify(event('MY_F1234','Yes'))});
 }};
 assert.equal((await sender.request('select_image',{content_id:'MY_F1234',show:true})).content_id,'MY_F1234');
 assert(sender.trace.includes('reply:image_selected:selection-event'));
 sender.hostId=null;await assert.rejects(sender.request('get_artmode_status'),/No distinct Art host/);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-art-test-')),file=path.join(dir,'state.json');
 let connections=[],requests=[],state='art-asleep',now=0,artwork='SAM-F9999';
 function make(event){let c={wait:Promise.resolve(),event,request:(n,p)=>{requests.push([n,p]);if(n==='get_current_artwork')return Promise.resolve({content_id:artwork});if(n==='select_image'){artwork=p.content_id;return Promise.resolve({event:n});}if(n==='get_artmode_status')return Promise.resolve({value:'on'});if(n==='get_content_list')return Promise.resolve({content_list:[{content_id:'MY_F1234',category_id:'MY-C0002'}]});return Promise.resolve({data:[]});},close:()=>{c.closed=true;}};connections.push(c);return c;}
 const raw=(p,app='org.tizen.art-app',src=-1)=>'[memory] memory/appfw/current_fullscreen_appid = String: '+app+'\n[memory] memory/system/source_type = Int32: '+src+'\n[memory] memory/pm/state = Int32: '+p;
 assert.equal(nativeState(raw(4)),'art-asleep');assert.equal(nativeState(raw(1)),'art-awake');assert.equal(nativeState(raw(1,'org.tizen.tv-viewer',13)),'other');assert.equal(nativeState(raw(2)),'unknown');
 async function finish(a){for(let i=0;i<30&&a.busy;i++)await new Promise(setImmediate);assert(!a.busy);}
 try{
  let a=new Controller({file,make,readNative:async()=>state,now:()=>now,delay:async()=>{}});a.schedule=()=>{};a.start();assert.equal(connections.length,0);
  a.save({enabled:true,photo:'MY_F1234'});await a.tick();assert.equal(connections.length,0);assert.equal(a.native,'art-asleep');
  await assert.rejects(a.show('MY_F1234'),/not confirmed awake/);assert.equal(connections.length,0);
  state='art-awake';await a.tick();assert.equal(connections.length,0);now+=6100;await a.tick();await finish(a);
  assert.equal(requests.filter(x=>x[0]==='select_image').length,1);assert.equal(artwork,'MY_F1234');assert.equal(a.note,'Personal artwork verified by Art API');assert(connections[0].closed);
  await a.tick();assert.equal(connections.length,1);
  // New sleep / wake: no connection while asleep, and no write when own art stays selected.
  state='art-asleep';await a.tick();assert.equal(connections.length,1);
  state='unknown';now+=1000;await a.tick();state='art-awake';await a.tick();now+=6100;await a.tick();await finish(a);
  assert.equal(requests.filter(x=>x[0]==='select_image').length,1);assert.equal(a.note,'Personal artwork already selected');
  state='other';await a.tick();artwork='SAM-F9999';state='art-awake';await a.tick();now+=6100;await a.tick();await finish(a);assert.equal(requests.filter(x=>x[0]==='select_image').length,2);
  // Sleeping before due cancels, even when default art is present.
  state='art-asleep';await a.tick();state='art-awake';await a.tick();state='art-asleep';now+=6100;await a.tick();assert.equal(requests.filter(x=>x[0]==='select_image').length,2);
  a.save({enabled:false,photo:'MY_F1234'});assert.equal(new Controller({file,make}).status().enabled,false);
  state='art-awake';artwork='SAM-F9999';assert((await a.show('MY_F1234')).ok);assert.equal(artwork,'MY_F1234');
  assert.equal(requests.filter(x=>x[0]==='select_image').length,3);a.stop();
  // A confirmed sleep may survive a temporarily disconnected root agent.
  let online=true,lateDefault=false;
  const recovered=new Controller({file,make,readNative:async()=>state,rootConnected:()=>online,now:()=>now,delay:async(ms)=>{if(ms===4000&&lateDefault){artwork='SAM-F9999';lateDefault=false;}}});
  recovered.schedule=()=>{};recovered.save({enabled:true,photo:'MY_F1234'});
  state='art-asleep';await recovered.tick();online=false;await recovered.tick();
  assert.equal(recovered.native,'unknown');assert.equal(recovered.pendingEntry,'art-asleep');
  online=true;state='art-awake';artwork='MY_F1234';lateDefault=true;await recovered.tick();
  assert(recovered.events.some(e=>e.event==='Native Art wake detected'));
  const before=requests.filter(x=>x[0]==='select_image').length;
  now+=5999;await recovered.tick();assert.equal(requests.filter(x=>x[0]==='select_image').length,before);
  now++;await recovered.tick();await finish(recovered);assert.equal(requests.filter(x=>x[0]==='select_image').length,before+1);
  assert.equal(artwork,'MY_F1234');await recovered.tick();assert.equal(requests.filter(x=>x[0]==='select_image').length,before+1);
  // A momentary loss in an already reconciled awake episode cannot cause another selection.
  online=false;await recovered.tick();online=true;await recovered.tick();now+=6100;await recovered.tick();
  assert.equal(requests.filter(x=>x[0]==='select_image').length,before+1);
  // Explicit enable on an already fully awake Art view permits one bounded check.
  recovered.save({enabled:true,photo:'MY_F1234'});artwork='SAM-F9999';await recovered.tick();now+=6100;await recovered.tick();await finish(recovered);
  assert.equal(requests.filter(x=>x[0]==='select_image').length,before+2);recovered.save({enabled:false,photo:'MY_F1234'});recovered.stop();
  // A standby event while the channel is opening must cancel before a write.
  state='art-awake';let release,opening;
  const cancelled=new Controller({file,readNative:async()=>state,delay:async()=>{},make(event){opening={wait:new Promise(ok=>release=ok),event,request(){assert.fail('request after standby');},close(){this.closed=true;release();}};return opening;}});
  cancelled.schedule=()=>{};cancelled.start();const pending=cancelled.show('MY_F1234');
  await new Promise(setImmediate);assert(opening);state='art-asleep';await cancelled.tick();
  await assert.rejects(pending,/cancelled/);assert(opening.closed);cancelled.stop();
  // Event-based proof works even if current_artwork remains stale.
  let conflict=false,wrong=false,queries=0;
  const eventController=new Controller({file,readNative:async()=>state,delay:async()=>{},make(emit){
      return {wait:Promise.resolve(),close(){},request(n,p){
          if(n==='get_artmode_status')return Promise.resolve({value:'on'});
          if(n==='get_content_list')return Promise.resolve({content_list:[{content_id:'MY_F1234',category_id:'MY-C0002'}]});
          if(n==='select_image'){emit(event(wrong?'MY_F0000':p.content_id,'Yes'));if(conflict)emit(event('SAM-F9999','Yes'));return Promise.resolve({event:n});}
          queries++;return Promise.resolve({content_id:'SAM-F9999'});
      }};
  }});
  state='art-awake';
  assert.equal((await eventController.show('MY_F1234')).verification,'image_selected');assert.equal(queries,0);
  conflict=true;await assert.rejects(eventController.show('MY_F1234'),/not confirmed/);assert.equal(queries,2);
  conflict=false;wrong=true;await assert.rejects(eventController.show('MY_F1234'),/not confirmed/);assert.equal(queries,4);

  // MSF recovery: require a specific absent-host failure, restart evidence,
  // older Art process, native HDMI1 and one termination per server generation.
  const {MSF_READ,msfInfo,msfTerminate,missingHost}=require('../service/local-art.js');
  const absent='No distinct Art host [own LAN; ms.channel.connect, host:self, ms.channel.ready]';
  assert(missingHost(Error(absent)));assert(missingHost(Error(absent.replace('self','missing'))));
  assert(!missingHost(Error(absent.replace('self','ambiguous'))));
  assert(!missingHost(Error('Art request timed out: get_artmode_status')));
  const boot='00000000-1111-2222-3333-444444444444';
  const info=(msf,art,restarts,kodi)=>({exit_code:0,stdout:'BOOT='+boot+'\nMSF='+msf+'\nRESTARTS='+restarts+'\nART='+art+'\nKODI='+(kodi?1:0)+'\n'});
  assert.equal(msfInfo(info('21:200','22:100',1,true)).newer,true);
  assert.equal(msfInfo(info('21:200','22:300',1,true)).newer,false);
  assert.equal(msfInfo(info('21:200','none',1,true)).newer,false);
  assert.equal(msfInfo(info('21:200','22:100',1,true)).kodi,true);
  assert.equal(msfInfo({exit_code:0,stdout:'garbage'}),null);
  const cp=require('child_process');
  for(const cmd of [MSF_READ,msfTerminate({boot,msf:'21:200',art:'22:100'})]){
      const syntax=cp.spawnSync('sh',['-n'],{input:cmd,encoding:'utf8'});assert.equal(syntax.status,0,syntax.stderr);
  }
  assert.throws(()=>msfTerminate({boot,msf:'1:2; reboot',art:'22:100'}));
  // Exercise the actual shell guard, against fake /proc and fake native tools.
  const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-msf-shell-')),proc=path.join(fixture,'proc'),bin=path.join(fixture,'bin'),calls=path.join(fixture,'calls');
  try{
    fs.mkdirSync(bin);fs.mkdirSync(path.join(proc,'sys/kernel/random'),{recursive:true});
    fs.writeFileSync(path.join(proc,'sys/kernel/random/boot_id'),boot+'\n');
    function procEntry(pid,name,start){
      const f=path.join(proc,String(pid));fs.mkdirSync(f,{recursive:true});
      fs.writeFileSync(path.join(f,'comm'),name+'\n');
      fs.writeFileSync(path.join(f,'stat'),pid+' ('+name+') S '+Array(18).fill('0').join(' ')+' '+start+' 0 0\n');
    }
    procEntry(21,'msf-server',200);procEntry(22,'DN_izen.art-app',100);
    function tool(name,body){fs.writeFileSync(path.join(bin,name),'#!/bin/sh\n'+body+'\n',{mode:0o700});}
    tool('systemctl','printf "MainPID=21\\nNRestarts=1\\n"');
    tool('ps','printf "PID COMMAND\\n22 DN_izen.art-app\\n"');
    tool('buxton2ctl','case "$3" in memory/appfw/current_fullscreen_appid) echo "[memory] $3 = String: org.tizen.tv-viewer";; memory/system/source_type) echo "[memory] $3 = Int32: 13";; memory/tvs/sourcetype) echo "[memory] $3 = String: $MOCK_SOURCE";; memory/pm/state) echo "[memory] $3 = Int32: $MOCK_POWER";; esac');
    tool('app_launcher','if [ "$1" = -t ]; then echo "$2" >> "$MOCK_CALLS"; else echo "result: not running"; exit 1; fi');
    tool('sleep',':');
    function shell(cmd,source='SOURCE_TYPE_HDMI1',power='1'){
      return cp.spawnSync('sh',['-c',cmd.replace(/\/proc\//g,proc+'/')],{encoding:'utf8',env:{...process.env,PATH:bin+':'+process.env.PATH,MOCK_SOURCE:source,MOCK_POWER:power,MOCK_CALLS:calls}});
    }
    const result=shell(MSF_READ);assert.equal(result.status,0,result.stderr);
    const parsed=msfInfo({exit_code:result.status,stdout:result.stdout});assert(parsed&&parsed.kodi&&parsed.newer);
    const cmd=msfTerminate(parsed);
    assert.match(shell(cmd,'SOURCE_TYPE_HDMI2').stdout,/MSF_REPAIR=guard/);
    assert.match(shell(cmd,'SOURCE_TYPE_HDMI1','4').stdout,/MSF_REPAIR=guard/);
    procEntry(22,'DN_izen.art-app',101);assert.match(shell(cmd).stdout,/MSF_REPAIR=guard/);
    procEntry(22,'DN_izen.art-app',100);assert(!fs.existsSync(calls));
    assert.match(shell(cmd).stdout,/MSF_REPAIR=terminated/);
    assert.equal(fs.readFileSync(calls,'utf8'),'org.tizen.art-app\n');
  }finally{fs.rmSync(fixture,{recursive:true,force:true});}

  let msfNow=0,msfState='art-awake',msfResult=info('21:100','22:200',0,false),hostError=absent,msfCalls=[],termResult='MSF_REPAIR=terminated',ownerOnline=true;
  const msfController=new Controller({file,now:()=>msfNow,delay:async()=>{},readNative:async()=>msfState,rootConnected:()=>ownerOnline,
      msfExecute:async(cmd,timeout,guard)=>{
          assert(guard());msfCalls.push(cmd);
          if(cmd===MSF_READ)return msfResult;
          assert.equal(msfState,'other');assert(cmd.includes('is_kodi ||'));
          assert(cmd.includes('app_launcher -t org.tizen.art-app'));return {exit_code:0,stdout:termResult};
      },make(emit){if(hostError)return {wait:Promise.reject(Error(hostError)),close(){}};
      return {wait:Promise.resolve(),close(){},request(n,p){
          if(n==='get_current_artwork')return Promise.resolve({content_id:artwork});
          if(n==='select_image'){artwork=p.content_id;emit(event(p.content_id,'Yes'));return Promise.resolve({event:n});}
          return Promise.resolve({value:'on'});
      }};}});
  msfController.schedule=()=>{};msfController.save({enabled:true,photo:'MY_F1234'});
  const msfTerms=()=>msfCalls.filter(x=>x!==MSF_READ).length;
  async function msfTick(state,advance=31000){msfState=state;msfNow+=advance;await msfController.tick();await finish(msfController);}
  // Initial normal generation, then absent host and younger server.
  await msfTick('art-awake');await msfTick('art-awake',6100);
  assert(msfController.msfFailure);await msfTick('art-awake');
  assert.equal(msfTerms(),0);assert.match(msfController.msfNote,/No confirmed/);
  msfResult=info('23:300','22:200',1,false);await msfTick('art-awake');
  assert.match(msfController.msfNote,/waiting for awake HDMI 1/);assert.equal(msfTerms(),0);
  await msfTick('art-asleep');assert.equal(msfTerms(),0);
  await msfTick('other');assert.equal(msfTerms(),0); // Other app, not Kodi.
  ownerOnline=false;msfResult=info('23:300','22:200',1,true);await msfTick('other');assert.equal(msfTerms(),0);
  ownerOnline=true;await msfTick('other');assert.equal(msfTerms(),1);assert.equal(msfController.msfRepairs,1);
  assert.equal(msfController.msfFailure,false);
  // New Art entry restores the chosen image, not the Samsung fallback.
  hostError=null;artwork='SAM-F9999';await msfTick('art-awake');await msfTick('art-awake',6100);
  assert.equal(artwork,'MY_F1234');assert.equal(msfTerms(),1);
  // Same generation fails again; never terminate again.
  hostError=absent;await assert.rejects(msfController.inspect(),/No distinct Art host/);
  msfResult=info('23:300','24:250',1,true);await msfTick('other');
  assert.equal(msfTerms(),1);assert.match(msfController.msfNote,/Already attempted/);
  // A distinct restart with an uncertain dispatch can be attempted once only.
  msfResult=info('25:500','24:250',2,true);termResult='MSF_REPAIR=uncertain';
  await msfTick('other');await msfTick('other');assert.equal(msfTerms(),2);
  assert.match(msfController.msfNote,/Already attempted/);
  const persisted=new Controller({file,msfExecute:async()=>{}});assert.equal(persisted.msfAttempted,boot+':25:500');
  // Ambiguous host is not evidence; explicit disable suppresses any repair.
  msfController.save({enabled:false,photo:'MY_F1234'});msfResult=info('26:600','24:250',3,true);
  await msfTick('other');assert.equal(msfTerms(),2);
  msfController.save({enabled:true,photo:'MY_F1234'});hostError=absent.replace('self','ambiguous');
  await msfTick('art-awake');await msfTick('art-awake',6100);
  assert.equal(msfController.msfFailure,false);await msfTick('other');assert.equal(msfTerms(),2);
  msfController.stop();

  let writes=0;assert((await selectVerified(async(n)=>{if(n==='select_image'){writes++;throw Error('Art request timed out: select_image');}return {content_id:'MY_F1234'};},'MY_F1234',async()=>{})).ok);assert.equal(writes,1);
  await assert.rejects(selectVerified(async(n)=>{if(n==='select_image')writes++;return {content_id:'SAM-F9999'};},'MY_F1234',async()=>{}),/not confirmed/);assert.equal(writes,2);
 }finally{fs.unlinkSync(file);if(fs.existsSync(file+".msf-attempt"))fs.unlinkSync(file+".msf-attempt");fs.rmdirSync(dir);}
 console.log('Local Art: gate, private photo validation, request correlation, persistence, opt-in and stop passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
