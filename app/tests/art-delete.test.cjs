'use strict';
const assert=require('assert').strict,fs=require('fs'),os=require('os'),path=require('path');
const {Controller,Channel}=require('../service/local-art.js');
const a='MY_F900001',b='MY_F900002';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-delete-'));
const file=path.join(tmp,'config.json');
function row(id){return {content_id:id,category_id:'MY-C0002',matte_id:'none'};}
(async()=>{
 let rows,shown,native,requests,mode,deleted;
 function reset(){rows=[row(a),row(b)];shown=b;native='art-awake';requests=[];mode='ok';deleted=0;}
 reset();
 const c=new Controller({file,delay:async()=>{},readNative:async()=>native,make(){return {wait:Promise.resolve(),close(){},request:async(n,p)=>{
  requests.push(n);
  if(n==='get_content_list')return {event:n,content_list:JSON.stringify(rows)};
  if(n==='get_current_artwork')return {content_id:shown};
  if(n==='delete_image_list'){
   assert.deepEqual(p,{content_id_list:[{content_id:a}]});deleted++;
   if(mode==='ok'||mode==='timeout')rows=rows.filter(p=>p.content_id!==a);
   if(mode==='timeout')throw Error('Art request timed out: delete_image_list');
   if(mode==='extra')rows=[];
   return {event:'delete_image_list'};
  }
  assert.fail('Unexpected request '+n);
 }}}});
 await assert.rejects(c.deletePhoto('SAM-F0001'),/single personal/);
 await assert.rejects(c.deletePhoto([a,b]),/single personal/);
 assert.equal(requests.length,0);
 c.saved={enabled:true,photo:a};await assert.rejects(c.deletePhoto(a),/restoration/);assert.equal(deleted,0);
 c.saved={enabled:false,photo:''};shown=a;await assert.rejects(c.deletePhoto(a),/current one/);assert.equal(deleted,0);
 shown='';await assert.rejects(c.deletePhoto(a),/unknown/);assert.equal(deleted,0);
 reset();native='art-asleep';await assert.rejects(c.deletePhoto(a),/not confirmed awake/);assert.equal(deleted,0);
 reset();rows=[row(b)];await assert.rejects(c.deletePhoto(a),/not found/);assert.equal(deleted,0);
 reset();rows.push(row(a));await assert.rejects(c.deletePhoto(a),/Ambiguous/);assert.equal(deleted,0);
 reset();rows.push({content_id:'SAM-F0001',category_id:'DEFAULT'});await assert.rejects(c.deletePhoto(a),/safely verify/);assert.equal(deleted,0);
 reset();mode='ignored';await assert.rejects(c.deletePhoto(a),/could not be verified/);assert.equal(deleted,1);
 reset();mode='extra';await assert.rejects(c.deletePhoto(a),/Other photos changed/);assert.equal(deleted,1);
 reset();mode='timeout';const recovered=await c.deletePhoto(a);assert(recovered.ok);assert.equal(deleted,1);assert.deepEqual(recovered.photos.map(p=>p.id),[b]);
 reset();c.saved={enabled:false,photo:a};const pending=c.deletePhoto(a);assert.throws(()=>c.save({enabled:true,photo:a}),/deletion/);const good=await pending;assert(good.ok);assert.equal(deleted,1);assert.deepEqual(c.saved,{enabled:false,photo:''});assert.deepEqual(JSON.parse(fs.readFileSync(file+'.pre-delete')),{enabled:false,photo:a});assert.deepEqual(JSON.parse(fs.readFileSync(file)),c.saved);
 assert(!c.busy&&!c.deleting);
 let ch=Object.create(Channel.prototype),received;ch.trace=[];ch.event=()=>{};ch.pending={id:'fixture',name:'delete_image_list',timer:null,ok:d=>received=d,no:assert.fail};
 ch.message({event:'d2d_service_message',data:JSON.stringify({event:'delete_image_list',id:'unrelated'})});assert.equal(received,undefined);
 ch.message({event:'d2d_service_message',data:JSON.stringify({event:'delete_image_list',id:'fixture'})});assert.equal(received.event,'delete_image_list');
 console.log('Art delete: one personal ID, awake/current/restoration guards, complete list, readback after timeout, no retry and saved-choice backup passed');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(tmp,{recursive:true,force:true}));
