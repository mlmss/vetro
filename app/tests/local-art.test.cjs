'use strict';
const assert=require('assert'), fs=require('fs'), os=require('os'), path=require('path');
const {Gate,Controller,config,photos,settings,Channel,localHost,maskedControl,hostClient}=require('../service/local-art.js');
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
 sender.hostId=null;await assert.rejects(sender.request('get_artmode_status'),/No distinct Art host/);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-art-test-')),file=path.join(dir,'state.json');
 let connections=[],requests=[];
 function make(event,closed){let c={wait:Promise.resolve(),event,request:(n,p)=>{requests.push([n,p]);return Promise.resolve({event:n});},close:()=>{if(closed)closed(Error('closed'));}};connections.push(c);return c;}
 try{
  let a=new Controller({file,make});a.start();assert.equal(connections.length,0);
  a.save({enabled:true,photo:'MY_F1234'});assert.equal(connections.length,1);
  let c=connections[0];c.event(fallback);assert.equal(requests.length,0);
  c.event(on);c.event(fallback);c.event(fallback);assert.equal(requests.length,1);assert.deepStrictEqual(requests[0],['select_image',{content_id:'MY_F1234',category_id:'MY-C0002',show:true}]);
  await Promise.resolve();a.save({enabled:false,photo:'MY_F1234'});c.event(off);c.event(on);c.event(fallback);assert.equal(requests.length,1);assert.equal(a.status().enabled,false);
  assert.equal(new Controller({file,make}).status().enabled,false);a.stop();
 }finally{fs.unlinkSync(file);fs.rmdirSync(dir);}
 console.log('Local Art: gate, private photo validation, request correlation, persistence, opt-in and stop passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
