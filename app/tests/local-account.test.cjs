'use strict';
const assert=require('assert').strict,fs=require('fs'),os=require('os'),path=require('path'),vm=require('vm'),cp=require('child_process');
const {Controller,decode,writeCommand}=require('../service/local-account.js');
const original={disableEnforceLogin:false,enforceLogin:1},target={disableEnforceLogin:true,enforceLogin:0};
function raw(v){return '[system] db/sso/disable_enforcelogin = Bool: '+(v.disableEnforceLogin?'True':'False')+'\n[system] db/comss/enforcelogin = Int32: '+v.enforceLogin+'\n';}
function result(values){return {exit_code:0,stdout:raw(values)};}
function fixture(start){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-account-'));
 const file=path.join(dir,'saved.json');
 let cur={...start},ready=true,mode='',commands=[],boot='00000000-0000-0000-0000-000000000001';
 const execute=async cmd=>{
  commands.push(cmd);
  if(cmd==='/usr/bin/buxton2ctl get memory memory/pm/state')return {exit_code:0,stdout:'[memory] memory/pm/state = Int32: '+(mode==='sleep'?4:1)};
  if(!cmd.includes('set-bool')&&!cmd.includes('set-int32'))return mode==='invalid'?{exit_code:0,stdout:'unexpected'}:result(cur);
  assert(fs.existsSync(file),'backup before write');
  assert(cmd.includes('memory/pm/state'));
  assert(cmd.includes('Int32: 1" ] || exit 3'));
  assert.equal(cp.spawnSync('sh',['-n'],{input:cmd}).status,0);
  if(mode==='sleep')return {exit_code:3};
  let a=/set-bool system db\/sso\/disable_enforcelogin ([01])/.exec(cmd);
  let b=/set-int32 system db\/comss\/enforcelogin ([01])/.exec(cmd);
  if(a)cur.disableEnforceLogin=a[1]==='1';
  if(mode==='partial')return {exit_code:5};
  if(b&&mode!=='mismatch')cur.enforceLogin=+b[1];
  return {exit_code:0};
 };
 const make=()=>new Controller({file,execute,available:()=>ready,bootId:()=>boot});
 return {file,commands,make,dispose:()=>(fs.existsSync(file)&&fs.unlinkSync(file),fs.rmdirSync(dir)),state:()=>cur,set:v=>{cur={...v};},mode:m=>{mode=m;},ready:v=>{ready=v;},boot:v=>{boot=v;}};
}
function request(action,expected,extra){return {action,expected,confirmed:true,...extra};}
(async()=>{
 assert.deepEqual(decode(result(original)).values,original);
 assert.deepEqual(decode({exit_code:0,stdout:raw(target).replace('Bool:','Boolean:')}).values,target);
 for(const stdout of ['',raw(original).replace('Int32: 1','Int32: 2'),raw(target)+'unexpected',raw(original).replace('system','memory')])assert.throws(()=>decode({exit_code:0,stdout}));
 assert.throws(()=>decode({exit_code:1,stdout:raw(target)}));
 const f=fixture(original);
 try{
  let c=f.make();assert.equal(f.commands.length,0);
  assert.deepEqual(await c.run({action:'inspect'}),{values:original,enabled:false,requested:false,canAdopt:false,backup:null,bootPending:false,bootNote:null});
  assert(!fs.existsSync(f.file));
  await assert.rejects(c.run({action:'enable',expected:original}),/confirm/);
  await assert.rejects(c.run(request('enable',target)),/changed/);
  let d=await c.run(request('enable',original));
  assert.deepEqual(d,{values:target,enabled:true,requested:true,canAdopt:false,backup:{original,source:'observed'},bootPending:false,bootNote:'Enabled for future boots'});
  assert.equal(fs.statSync(f.file).mode&0o777,0o600);
  c=f.make();assert.deepEqual((await c.run({action:'inspect'})).backup.original,original);
  assert.equal(c.pendingBoot(),false);let n=f.commands.length;
  assert.equal(await c.bootRestore(),true);assert.equal(f.commands.length,n);
  f.boot('00000000-0000-0000-0000-000000000002');f.set({disableEnforceLogin:true,enforceLogin:1});
  assert(c.pendingBoot());f.mode('sleep');assert.equal(await c.bootRestore(),false);assert(c.pendingBoot());
  assert.deepEqual(f.state(),{disableEnforceLogin:true,enforceLogin:1});
  f.mode('');assert.equal(await c.bootRestore(),true);assert(!c.pendingBoot());
  assert.deepEqual(f.state(),target);assert(!f.commands.filter(x=>x.includes('set-int32')).slice(-1)[0].includes('set-bool'));
  c=f.make();assert(!c.pendingBoot());n=f.commands.length;assert.equal(await c.bootRestore(),true);assert.equal(f.commands.length,n);
  f.boot('00000000-0000-0000-0000-000000000003');f.set({disableEnforceLogin:true,enforceLogin:1});
  f.mode('partial');assert.equal(await c.bootRestore(),true);assert(!c.pendingBoot());
  n=f.commands.length;assert.equal(await c.bootRestore(),true);assert.equal(f.commands.length,n);
  // A later actual boot may try once again.
  f.boot('00000000-0000-0000-0000-000000000004');f.mode('');assert.equal(await c.bootRestore(),true);
  assert.deepEqual(f.state(),target);

  assert.deepEqual(await c.run(request('restore',target)),{values:original,enabled:false,requested:false,canAdopt:false,backup:null,bootPending:false,bootNote:null});
  assert(!fs.existsSync(f.file));
  f.set(target);
  await assert.rejects(c.run(request('enable',target)),/outside Vetro/);
  await assert.rejects(c.run(request('restore',target)),/No saved/);
  await assert.rejects(c.run(request('adopt',target)),/explicitly verified/);
  const before=f.commands.length;
  d=await c.run(request('adopt',target,{knownPriorConfirmed:true}));
  assert.equal(f.commands.length,before+1);
  assert.equal(d.backup.source,'adopted');assert.deepEqual(d.backup.original,original);
  await c.run(request('restore',target));
  f.set({disableEnforceLogin:true,enforceLogin:1});
  d=await c.run(request('adopt',f.state(),{knownPriorConfirmed:true}));
  assert.equal(d.requested,false);assert.equal(d.backup.source,'adopted');assert.deepEqual(d.backup.original,original);
  assert.equal(c.pendingBoot(),false);
  d=await c.run(request('enable',f.state()));assert.equal(d.requested,true);
  f.mode('sleep');await assert.rejects(c.run(request('restore',target)),/refused/);
  f.boot('00000000-0000-0000-0000-000000000005');assert(!c.pendingBoot(),'disable persisted before failed restore');
  f.mode('');await c.run(request('restore',target));
  // v1 backup migration is never an implicit boot opt-in.
  fs.writeFileSync(f.file,JSON.stringify({version:1,source:'observed',original}));
  assert(!c.pendingBoot());await c.run(request('restore',original));
  f.mode('partial');await assert.rejects(c.run(request('enable',original)),/saved original retained/);
  assert.deepEqual(f.state(),{disableEnforceLogin:true,enforceLogin:1});
  assert.deepEqual(JSON.parse(fs.readFileSync(f.file)).original,original);
  f.mode('');await c.run(request('restore',f.state()));assert.deepEqual(f.state(),original);
  f.mode('sleep');await assert.rejects(c.run(request('enable',original)),/refused/);
  assert.deepEqual(f.state(),original);assert(fs.existsSync(f.file));
  f.mode('');await c.run(request('restore',original));assert(!fs.existsSync(f.file));
  f.mode('mismatch');await assert.rejects(c.run(request('enable',original)),/not verified/);
  assert(fs.existsSync(f.file));f.mode('');await c.run(request('restore',f.state()));
  f.mode('invalid');await assert.rejects(c.run({action:'inspect'}),/not supported/);assert(!fs.existsSync(f.file));f.mode('');
  fs.writeFileSync(f.file,'corrupt');await assert.rejects(c.run(request('enable',original)),/backup is invalid/);
  fs.unlinkSync(f.file);f.ready(false);await assert.rejects(c.run({action:'inspect'}),/Root unavailable/);
 }finally{f.dispose();}
 const html=require('../service/dashboard.js')();
 const js=html.slice(html.indexOf('<script>')+8,html.lastIndexOf('</script>'));
 new Function(js);
 assert.match(html,/id="localAccountEnabled" type="checkbox" disabled/);
 assert(html.indexOf('id="localAccountHeading"')>html.indexOf('id="quickPanel-art"'));
 const els={};const $=id=>els[id]||(els[id]={disabled:false,hidden:false,checked:false,textContent:''});
 let calls=[],confirm=false,reply={values:target,enabled:true,requested:false,canAdopt:true,backup:null},fail=false;
 const ctx={$,window:{confirm:()=>confirm},api:async (url,body)=>{calls.push({url,body});assert.equal(url,'/local-account');if(fail)throw Error('Root unavailable');return reply;},Promise};
 vm.createContext(ctx);
 vm.runInContext(js.slice(js.indexOf('var localAccountData='),js.indexOf('var nativeArtBusy=')),ctx);
 assert.equal(calls.length,0);
 await $('localAccountRead').onclick();assert($('localAccountEnabled').disabled);assert(!$('localAccountAdopt').hidden);assert.match($('localAccountValues').textContent,/disable_enforcelogin: True · enforcelogin: 0/);
 await $('localAccountAdopt').onclick();assert.equal(calls.length,1);
 confirm=true;reply={values:target,enabled:true,requested:true,canAdopt:false,backup:{original,source:'adopted'}};
 await $('localAccountAdopt').onclick();assert.equal(calls[calls.length-1].body.action,'adopt');assert.equal(calls[calls.length-1].body.knownPriorConfirmed,true);
 assert(!$('localAccountEnabled').disabled);
 $('localAccountEnabled').checked=false;reply={values:original,enabled:false,requested:false,canAdopt:false,backup:null,bootPending:false,bootNote:null};
 await $('localAccountEnabled').onchange();assert.equal(calls[calls.length-1].body.action,'restore');
 $('localAccountEnabled').checked=true;reply={values:target,enabled:true,requested:true,canAdopt:false,backup:{original,source:'observed'},bootPending:false,bootNote:'Enabled for future boots'};
 await $('localAccountEnabled').onchange();assert.equal(calls[calls.length-1].body.action,'enable');
 fail=true;await $('localAccountRead').onclick();assert($('localAccountEnabled').disabled);assert.match($('localAccountStatus').textContent,/read settings again/);
 // Replay the actual scheduler from main.js with a delayed root connection and a busy unrelated launcher.
 const main=fs.readFileSync(require.resolve('../service/main.js'),'utf8');
 const taskSource=main.slice(main.indexOf('function startLocalAccountBoot(){'),main.indexOf('// The update lock does not wait'));
 let clock=0,root=false,pending=true,interval=null,bootCalls=0,cleared=0;
 const taskCtx={serviceOwner:true,localAccountBootTimer:null,platform:{status:()=>({agent:{connected:root}})},os:{uptime:()=>615},
  Date:{now:()=>clock},localAccount:{busy:false,bootNote:null,pendingBoot:()=>pending,bootRestore:async()=>{bootCalls++;pending=false;return true;}},
  setInterval:fn=>{interval=fn;return {unref(){}};},clearInterval:()=>{cleared++;interval=null;}};
 vm.createContext(taskCtx);vm.runInContext(taskSource,taskCtx);
 taskCtx.startLocalAccountBoot();assert(interval);
 for(let i=0;i<60;i++){clock+=10000;interval();}assert.equal(bootCalls,0); // root delayed for 10 minutes
 root=true;clock+=10000;pending=null;interval();assert.equal(bootCalls,0);assert(interval);
 pending=true;clock+=10000;interval();assert.equal(bootCalls,0);
 clock+=30000;interval();await new Promise(setImmediate);assert.equal(bootCalls,1);assert(!interval);
 taskCtx.startLocalAccountBoot();interval();assert(!interval);assert.equal(bootCalls,1);
 assert(cleared>=2);
 console.log('Local Art account settings: typed reads, backup, adoption, failure, restore, late-root scheduler and dashboard passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
