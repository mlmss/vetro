'use strict';
const assert=require('assert'), fs=require('fs'), os=require('os'), path=require('path');
const {Gate,Controller,config,photos,settings,Channel}=require('../service/local-art.js');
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
// Real message matching, without a network or credential.
let out=[];let ch=Object.create(Channel.prototype);ch.pending={id:'abc',ok:d=>out.push(d.value),no:()=>assert.fail(),timer:null};ch.event=d=>out.push(d.event);
ch.message({event:'d2d_service_message',data:JSON.stringify({event:'get_artmode_status',request_id:JSON.stringify({id:'abc'}),value:'on'})});assert.deepStrictEqual(out,['on','get_artmode_status']);
(async()=>{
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
