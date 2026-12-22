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
  state='art-awake';await a.tick();assert.equal(connections.length,0);now+=1600;await a.tick();await finish(a);
  assert.equal(requests.filter(x=>x[0]==='select_image').length,1);assert.equal(artwork,'MY_F1234');assert.equal(a.note,'Personal artwork verified by Art API');assert(connections[0].closed);
  await a.tick();assert.equal(connections.length,1);
  // New sleep / wake: no connection while asleep, and no write when own art stays selected.
  state='art-asleep';await a.tick();assert.equal(connections.length,1);
  state='unknown';now+=1000;await a.tick();state='art-awake';await a.tick();now+=1600;await a.tick();await finish(a);
  assert.equal(requests.filter(x=>x[0]==='select_image').length,1);assert.equal(a.note,'Personal artwork already selected');
  state='other';await a.tick();artwork='SAM-F9999';state='art-awake';await a.tick();now+=1600;await a.tick();await finish(a);assert.equal(requests.filter(x=>x[0]==='select_image').length,2);
  // Sleeping before due cancels, even when default art is present.
  state='art-asleep';await a.tick();state='art-awake';await a.tick();state='art-asleep';now+=1600;await a.tick();assert.equal(requests.filter(x=>x[0]==='select_image').length,2);
  a.save({enabled:false,photo:'MY_F1234'});assert.equal(new Controller({file,make}).status().enabled,false);
  state='art-awake';artwork='SAM-F9999';assert((await a.show('MY_F1234')).ok);assert.equal(artwork,'MY_F1234');
  assert.equal(requests.filter(x=>x[0]==='select_image').length,3);a.stop();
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
  let writes=0;assert((await selectVerified(async(n)=>{if(n==='select_image'){writes++;throw Error('Art request timed out: select_image');}return {content_id:'MY_F1234'};},'MY_F1234',async()=>{})).ok);assert.equal(writes,1);
  await assert.rejects(selectVerified(async(n)=>{if(n==='select_image')writes++;return {content_id:'SAM-F9999'};},'MY_F1234',async()=>{}),/not confirmed/);assert.equal(writes,2);

 // Motion timer is native, constrained by live capability list and backed up before write.
 const timerFile=path.join(dir,'motion-backup.json');let timer='30',timerWrites=[],timerTimeout=false,ignoreTimer=false;
 const sensor=new Controller({file, timerBackupFile:timerFile,readNative:async()=>state,delay:async()=>{},make(){
   return {wait:Promise.resolve(),close(){},request(n,p){
     if(n==='get_artmode_settings')return Promise.resolve({data:JSON.stringify([{item:'motion_timer',value:timer,valid_values:'["off","5","15","30","60","120","240"]'},{item:'brightness_sensor_setting',value:'on'}])});
     if(n==='set_motion_timer'){
       const b=JSON.parse(fs.readFileSync(timerFile,'utf8'));assert.equal(b.previous,timer);assert.equal(b.original,'30');timerWrites.push(p.value);
       if(!ignoreTimer)timer=p.value;
       if(timerTimeout)return Promise.reject(Error('Art request timed out: set_motion_timer'));
       return Promise.resolve({event:n});
     }
     assert.fail('Unexpected sensor command: '+n);
   }};
 }});
 state='art-awake';
 const read=await sensor.sensorSettings();assert.equal(read.settings[0].value,'30');assert(read.settings[0].valid_values.includes('5'));
 await assert.rejects(sensor.setMotionTimer('1'),/Invalid/);await assert.rejects(sensor.setMotionTimer('180'),/not supported/);assert.equal(timerWrites.length,0);assert(!fs.existsSync(timerFile));
 assert.equal((await sensor.setMotionTimer('30')).changed,false);assert.equal(timerWrites.length,0);
 assert.equal((await sensor.setMotionTimer('5')).settings[0].value,'5');assert.deepStrictEqual(sensor.timerBackup(),{original:'30',previous:'30'});
 timerTimeout=true;assert.equal((await sensor.setMotionTimer('30')).settings[0].value,'30');assert.deepStrictEqual(sensor.timerBackup(),{original:'30',previous:'5'});
 assert.deepStrictEqual(timerWrites,['5','30']);
 ignoreTimer=true;await assert.rejects(sensor.setMotionTimer('15'),/not confirmed/);assert.deepStrictEqual(timerWrites,['5','30','15']);
 state='art-asleep';await assert.rejects(sensor.setMotionTimer('5'),/not confirmed awake/);assert.equal(timerWrites.length,3);
 fs.unlinkSync(timerFile);
 }finally{fs.unlinkSync(file);fs.rmdirSync(dir);}
 console.log('Local Art: gate, private photo validation, request correlation, persistence, opt-in and stop passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
