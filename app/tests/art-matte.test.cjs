'use strict';
// Artificial fixture IDs and dimensions; no identifiers or captures from a real TV.
const assert=require('assert').strict,{Controller,Channel,matteOptions,portraitFor,matteRefusal,photos}=require('../service/local-art.js');
const samplePhoto='MY_F'+String(918271),otherPhoto='MY_F'+String(918272),missingPhoto='MY_F'+String(918299),nonPersonal='SAM-F'+String(918273);
const offer={matte_type_list:JSON.stringify([{matte_type:'none'},{matte_type:'modernthin'},{matte_type:'modernwide'},{matte_type:'flexible'}]),matte_color_list:JSON.stringify([{color:'polar',R:255,G:255,B:255},{color:'black',R:0,G:0,B:0}])};
assert.deepEqual(matteOptions(offer).map(o=>o.id),['none','modernthin_polar','modernthin_black','modernwide_polar','modernwide_black','flexible_polar','flexible_black']);
assert.deepEqual(matteOptions({matte_list:'["shadowbox_polar","none"]'}).map(o=>o.id),['shadowbox_polar','none']);
assert.throws(()=>matteOptions({matte_type_list:'["bad/path"]'}),/could not be read/);
assert.equal(portraitFor('modernthin_black',{portraitMatte:'flexible_polar'},[]),'flexible_polar');
assert.equal(portraitFor('modernthin_black',{},[]),'none');
assert.equal(portraitFor('none',{portraitMatte:'flexible_polar'},[]),'none');
assert.equal(matteRefusal('change_matte',{error_code:'-7'}).message,'Art request refused: change_matte (Samsung error -7)');
assert.equal(matteRefusal('change_matte',{error_code:'secret private payload'}).message,'Art request refused: change_matte (Samsung error unknown)');
let refused;
const fixture={pending:{id:'test',name:'change_matte',timer:null,no(e){refused=e;}},event(){}};
Channel.prototype.message.call(fixture,{event:'d2d_service_message',data:JSON.stringify({event:'error',request_id:JSON.stringify({id:'test'}),error_code:-7})});
assert.match(refused.message,/Samsung error -7/);
(async()=>{
 let packet;
 const mock={wait:Promise.resolve(),hostId:'host',record(){},event(){},socket:{write(frame){
  let off=(frame[1]&127)===126?4:2;
  let mask=frame.subarray(off,off+4),payload=Buffer.from(frame.subarray(off+4));
  for(let i=0;i<payload.length;i++)payload[i]^=mask[i%4];
  packet=JSON.parse(JSON.parse(payload.toString()).params.data);
 }}};
 const pending=Channel.prototype.request.call(mock,'change_matte',{content_id:samplePhoto,matte_id:'modernthin_polar',portrait_matte_id:'flexible_polar'});
 await Promise.resolve();
 assert.match(packet.id,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
 assert.equal(packet.request_id,packet.id);
 function message(data){Channel.prototype.message.call(mock,{event:'d2d_service_message',data:JSON.stringify(data)});}
 message({event:'matte_changed',content_id:otherPhoto,matte_id:'modernthin_polar'});
 assert(mock.pending);
 message({event:'matte_changed',content_id:samplePhoto,matte_id:'modernthin_polar'});
 assert.equal((await pending).event,'matte_changed');
 let state='art-awake',matte='none',portrait='none',writes=[],ignore=false,refuse=false,dedicated=null,timeout=false,commands=[];
 const controller=new Controller({file:'/nonexistent/vetro-matte-test.json',readNative:async()=>state,delay:async()=>{},make(){return {wait:Promise.resolve(),close(){},request:async(n,p)=>{commands.push(n);if(n==='get_matte_list')return offer;if(n==='get_content_matte_list')return {content_matte_list:JSON.stringify([{content_id:samplePhoto,matte_id:dedicated||matte,portrait_matte_id:portrait}])};if(n==='get_content_list')return {content_list:JSON.stringify([{content_id:samplePhoto,category_id:'MY-C0002',matte_id:matte,portrait_matte_id:portrait,width:1600,height:900}])};if(n==='change_matte'){writes.push(p);if(refuse)throw matteRefusal(n,{error_code:-7});if(timeout)throw Error('Art request timed out: change_matte');if(!ignore){matte=p.matte_id;portrait=p.portrait_matte_id;}return {event:'change_matte'};}throw Error(n);}};}});
 assert.equal((await controller.mattes()).options.length,7);assert.equal(writes.length,0);
 let r=await controller.changeMatte(samplePhoto,'modernthin_polar');assert.equal(r.matte,'modernthin_polar');assert.deepEqual(writes,[{content_id:samplePhoto,matte_id:'modernthin_polar',portrait_matte_id:'flexible_polar'}]);assert(!commands.includes('select_image'));assert.equal(r.photos[0].portraitMatte,'flexible_polar');
 await controller.changeMatte(samplePhoto,'modernthin_polar');assert.equal(writes.length,1);
 await assert.rejects(controller.changeMatte(samplePhoto,'unsupported_black'),/not offered/);assert.equal(writes.length,1);
 await assert.rejects(controller.changeMatte(nonPersonal,'none'),/personal photo/);
 await assert.rejects(controller.changeMatte(missingPhoto,'none'),/Photo not found/);assert.equal(writes.length,1);
 ignore=true;await assert.rejects(controller.changeMatte(samplePhoto,'none'),/could not be verified.*reply change_matte.*photo list: modernthin_polar; matte list: modernthin_polar/);assert.equal(writes.length,2);assert.equal(writes[1].portrait_matte_id,'none');
 ignore=false;refuse=true;await assert.rejects(controller.changeMatte(samplePhoto,'modernthin_black'),/Samsung error -7.*landscape=modernthin_black, portrait=flexible_black/);assert.equal(writes.length,3);
 refuse=false;ignore=true;dedicated='modernthin_black';r=await controller.changeMatte(samplePhoto,'modernthin_black');assert.equal(r.verification,'content matte list');assert.equal(r.photos[0].matte,'modernthin_black');assert.equal(writes.length,4);
 dedicated=null;timeout=true;await assert.rejects(controller.changeMatte(samplePhoto,'modernthin_black'),/Request: timeout.*photo list: modernthin_polar; matte list: modernthin_polar/);assert.equal(writes.length,5);
 state='art-asleep';await assert.rejects(controller.changeMatte(samplePhoto,'none'),/not confirmed awake/);assert.equal(writes.length,5);
 assert.equal(controller.saved.enabled,false);
 let calls=[],waits=[],previewState='art-awake',previewFailure=null;
 const preview=new Controller({file:'/nonexistent/vetro-preview-test.json',readNative:async()=>previewState,delay:async(ms)=>{waits.push(ms);},make(){return {wait:Promise.resolve(),close(){},request:async(n,p)=>{
  calls.push({n,p});
  if(n==='get_content_list')return {content_list:JSON.stringify([{content_id:samplePhoto,category_id:'MY-C0002',matte_id:'none'}])};
  if(n==='get_matte_list')return offer;
  if(n==='start_preview'){if(previewFailure==='timeout')throw Error('Art request timed out: start_preview');if(previewFailure==='refuse')throw matteRefusal(n,{error_code:-7});return {event:'preview_started'};}
  if(n==='stop_preview')return {event:'preview_stopped'};
  throw Error('Unexpected request '+n);
 }}}});
 let pres=await preview.previewMatte(samplePhoto,'modernthin_polar');
 assert.equal(pres.start,'preview_started');assert.equal(pres.stop,'preview_stopped');assert.deepEqual(waits,[15000]);
 assert.deepEqual(calls.map(x=>x.n),['get_content_list','get_matte_list','start_preview','stop_preview']);
 assert.deepEqual(calls[2].p,{content_id:samplePhoto,category_id:'MY-C0002',matte_id:'modernthin_polar',portrait_matte_id:'flexible_polar'});
 calls=[];waits=[];previewFailure='timeout';pres=await preview.previewMatte(samplePhoto,'modernthin_polar');assert.equal(pres.start,'timeout');assert.deepEqual(waits,[]);assert.equal(calls.filter(x=>x.n==='stop_preview').length,1);
 calls=[];previewFailure='refuse';await assert.rejects(preview.previewMatte(samplePhoto,'modernthin_polar'),/Samsung error -7/);assert(!calls.some(x=>x.n==='stop_preview'));
 calls=[];previewState='art-asleep';await assert.rejects(preview.previewMatte(samplePhoto,'none'),/not confirmed awake/);assert.deepEqual(calls,[]);

 console.log('Art matte: dynamic options, legacy IDs, personal photo-only, single verified write, no retry and no asleep writes passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
