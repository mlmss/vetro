'use strict';
const assert=require('assert').strict,vm=require('vm');
const html=require('../service/dashboard.js')();
const js=html.slice(html.indexOf('<script>')+8,html.lastIndexOf('</script>'));
new Function(js);
const htmlOnly=html.slice(0,html.indexOf('<script>'));
assert.match(htmlOnly,/id="qtab-art"[^>]+aria-controls="quickPanel-art"/);
const panel=htmlOnly.slice(htmlOnly.indexOf('id="quickPanel-art"'),htmlOnly.indexOf('id="quickPanel-developer"'));
for(const id of ['localArtPhoto','localArtEnable','nativeArtRefresh','artWakeContinuous','artWakeStop','artNightStop','artNightDelay','artWakeStatus','nativeArtBackup','localArtEvents']){
 assert.match(panel,new RegExp('id="'+id+'"'));
}
for(const id of ['artWakeDry','artWakeEnable','artWakeDay','liveSensorList','liveSensorPick','liveSensorSample','liveSensorResult']){
 assert(!htmlOnly.includes('id="'+id+'"'));assert(!js.includes("$('"+id+"')"));
}
assert(!js.includes("api('/live-sensors'"));
assert.match(js,/if\(id==='art'\)refreshArtOverview\(\)/);
class Element{
 constructor(){this.children=[];this.value='';this.checked=false;this.disabled=false;this.hidden=false;this.text='';}
 set textContent(x){this.text=String(x);this.children=[];this.value='';}
 get textContent(){return this.text;}
 setAttribute(k,v){this[k]=v;}
 removeAttribute(k){delete this[k];}
 appendChild(el){this.children.push(el); if(this.children.length===1&&el.value)this.value=el.value;return el;}
}
const els=new Map();
function $(id){assert(htmlOnly.includes('id="'+id+'"'),'Missing DOM id '+id);if(!els.has(id))els.set(id,new Element());return els.get(id);}
const calls=[];
const samplePhoto='MY_F'+String(918311);
const night={enabled:true,threshold:1,delaySeconds:60,note:'Light above night threshold'};
let wake={enabled:true,continuous:true,threshold:0,saved:{threshold:0,night},night,state:'awake',armed:true,sensor:{light:2,motion:1},note:'Armed; Art awake'};
let art={enabled:true,photo:samplePhoto,note:'Requested photo reported shown by Art event',msfRecovery:{note:'Watching MSF generation'},events:[{time:'2026-01-01',event:'Art wake detected'}]};
let native={settings:[{item:'motion_timer',value:'30',values:['off','5','30'],writable:true}],backup:{motion_timer:{original:'30',previous:'5'}}};
let confirmDelete=true,deletedPhoto=false;
let fail=false,matte='modernthin_polar';
const api=async(path,payload)=>{
 calls.push({path,payload});
 if(fail&&path==='/art-wake')throw Error('Root unavailable');
 if(path==='/art-wake'){
  if(payload?.action==='stop')wake={enabled:false,saved:null,note:'Disabled',night:{enabled:false},state:'unknown'};
  if(payload?.action==='start')wake={enabled:true,continuous:true,saved:{threshold:payload.threshold,night:payload.night},threshold:payload.threshold,night:payload.night,state:'awake',note:'Armed; Art awake'};
  if(payload?.action==='night-disable'){wake.night.enabled=false;wake.saved.night.enabled=false;}
  return wake;
 }
 if(path==='/local-art'){
  if(payload?.action==='inspect')return {photos:deletedPhoto?[]:[{id:samplePhoto,matte}]};
  if(payload?.action==='delete'){deletedPhoto=true;return {ok:true,photo:payload.photo,photos:[]};}
  if(payload?.action==='mattes')return {options:[{id:'none',style:'none',color:''},{id:'modernthin_polar',style:'modernthin',color:'polar'},{id:'modernthin_black',style:'modernthin',color:'black'}]};
  if(payload?.action==='matte'){matte=payload.matte;return {ok:true,photo:samplePhoto,matte,photos:[{id:samplePhoto,matte}]};}
  if(payload?.action==='disable')art.enabled=false;
  if(payload?.action==='save'){art.enabled=true;art.photo=payload.photo;}
  return art;
 }
 if(path==='/native-art-settings')return native;
 throw Error('Unexpected API '+path);
};
let uploadHeader={},uploadCount=0,matteMismatch=false;
class XHR {
 constructor(){this.upload={};}
 open(method,path){assert.equal(path,'/local-art/upload');}
 setRequestHeader(k,v){uploadHeader[k]=v;}
 send(){uploadCount++;this.status=200;this.responseText=JSON.stringify({ok:true,photo:samplePhoto,photos:[{id:samplePhoto,matte:matteMismatch?'none':'modernthin_black'}],matteVerified:!matteMismatch,actualMatte:matteMismatch?'none':'modernthin_black'});this.onload();}
}
const ctx={$,api,XMLHttpRequest:XHR,document:{createElement:()=>new Element()},window:{confirm:()=>confirmDelete},Promise,console};
vm.createContext(ctx);
vm.runInContext(js.slice(js.indexOf('var nativeArtBusy='),js.indexOf('var bootUpdate=loadUpdate();')),ctx);
(async()=>{
 assert.equal(calls.length,0);
 await ctx.refreshArtOverview();
 assert.deepEqual(calls.map(x=>[x.path,x.payload]),[['/art-wake',undefined],['/local-art',undefined]]);
 assert.equal($('artWakeThreshold').value,0);assert.equal($('artNightThreshold').value,1);assert.equal($('artNightDelay').value,60);
 assert($('artWakeThreshold').disabled);assert($('artWakeContinuous').disabled);assert(!$('artWakeStop').disabled);
 assert.match($('localArtStatus').textContent,/Selected photo confirmed.*Art connection monitored/);
 assert(!/keys sent|remote observers|armed true/.test($('artWakeStatus').textContent));
 await $('artWakeStop').onclick();assert(!$('artWakeThreshold').disabled);assert(!$('artWakeContinuous').disabled);
 $('artWakeThreshold').value=0;$('artNightEnabled').checked=true;$('artNightThreshold').value=1;$('artNightDelay').value=90;
 await $('artWakeContinuous').onclick();
 const payload=calls[calls.length-1].payload;
 assert.equal(JSON.stringify(payload),JSON.stringify({action:'start',threshold:0,dry:false,daily:true,night:{enabled:true,threshold:1,delaySeconds:90},continuous:true,confirmed:true,resumeNight:false}));
 await $('artNightStop').onclick();assert.equal(calls[calls.length-1].payload.action,'night-disable');
 await ctx.localArtRun('reload');assert.equal($('localArtPhoto').value,samplePhoto);
 assert(!htmlOnly.includes('id="localArtMatteApply"'));assert(!htmlOnly.includes('id="localArtMattePreview"'));
 await $('localArtUploadMatteLoad').onclick();assert.equal($('localArtUploadMatteStyle').value,'none');
 $('localArtUploadMatteStyle').value='modernthin';$('localArtUploadMatteStyle').onchange();$('localArtUploadMatteColor').value='black';
 $('localArtFiles').files=[{name:'sample.jpg',size:10}];await $('localArtUpload').onclick();assert.equal(uploadHeader['X-Vetro-Art-Matte'],'modernthin_black');assert.equal(uploadCount,1);assert.match($('localArtUploadStatus').textContent,/imported and verified with modernthin_black/);
 matteMismatch=true;$('localArtFiles').files=[{name:'a.jpg',size:10},{name:'b.jpg',size:10}];await $('localArtUpload').onclick();assert.equal(uploadCount,2);assert.match($('localArtUploadStatus').textContent,/1 imported.*No further photos sent/);
 await ctx.localArtRun('show');assert(calls.some(x=>x.payload?.action==='show'&&x.payload.photo===samplePhoto));
 await ctx.localArtRun('enable');assert(calls.some(x=>x.payload?.action==='save'&&x.payload.photo===samplePhoto));
 await ctx.localArtRun('disable');assert(!art.enabled);
 confirmDelete=false;await $('localArtDelete').onclick();assert(!calls.some(x=>x.payload?.action==='delete'));
 confirmDelete=true;await $('localArtDelete').onclick();assert(calls.some(x=>x.payload?.action==='delete'&&x.payload.photo===samplePhoto&&x.payload.confirmed===true));assert($('localArtDelete').disabled);assert.match($('localArtStatus').textContent,/Photo deleted and verified/);
 ctx.nativeArtRun({action:'inspect'});await new Promise(setImmediate);assert.equal($('nativeArtBackup').hidden,false);assert.equal($('nativeArtRows').children.length,1);
 fail=true;await ctx.artWakeRun();assert($('artWakeContinuous').disabled);assert($('artWakeThreshold').disabled);
 assert(!calls.some(x=>x.path==='/live-sensors'||x.payload?.dry===true||x.payload?.continuous===false));
 console.log('Art dashboard: dedicated tab, read-only opening, continuous-only controls, photo actions, backup and safe unavailable state passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
