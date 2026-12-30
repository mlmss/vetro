'use strict';
const assert=require('assert').strict,fs=require('fs'),os=require('os'),path=require('path'),vm=require('vm'),cp=require('child_process');
const {Controller,decode,writeCommand}=require('../service/local-account.js');
const original={disableEnforceLogin:false,enforceLogin:1},target={disableEnforceLogin:true,enforceLogin:0};
function raw(v){return '[system] db/sso/disable_enforcelogin = Bool: '+(v.disableEnforceLogin?'True':'False')+'\n[system] db/comss/enforcelogin = Int32: '+v.enforceLogin+'\n';}
function result(values){return {exit_code:0,stdout:raw(values)};}
function fixture(start){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-account-'));
 const file=path.join(dir,'saved.json');
 let cur={...start},ready=true,mode='',commands=[];
 const execute=async cmd=>{
  commands.push(cmd);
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
 const make=()=>new Controller({file,execute,available:()=>ready});
 return {file,commands,make,dispose:()=>(fs.existsSync(file)&&fs.unlinkSync(file),fs.rmdirSync(dir)),state:()=>cur,set:v=>{cur={...v};},mode:m=>{mode=m;},ready:v=>{ready=v;}};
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
  assert.deepEqual(await c.run({action:'inspect'}),{values:original,enabled:false,backup:null});
  assert(!fs.existsSync(f.file));
  await assert.rejects(c.run({action:'enable',expected:original}),/confirm/);
  await assert.rejects(c.run(request('enable',target)),/changed/);
  let d=await c.run(request('enable',original));
  assert.deepEqual(d,{values:target,enabled:true,backup:{original,source:'observed'}});
  assert.equal(fs.statSync(f.file).mode&0o777,0o600);
  c=f.make();assert.deepEqual((await c.run({action:'inspect'})).backup.original,original);
  assert.deepEqual(await c.run(request('restore',target)),{values:original,enabled:false,backup:null});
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
 let calls=[],confirm=false,reply={values:target,enabled:true,backup:null},fail=false;
 const ctx={$,window:{confirm:()=>confirm},api:async (url,body)=>{calls.push({url,body});assert.equal(url,'/local-account');if(fail)throw Error('Root unavailable');return reply;},Promise};
 vm.createContext(ctx);
 vm.runInContext(js.slice(js.indexOf('var localAccountData='),js.indexOf('var nativeArtBusy=')),ctx);
 assert.equal(calls.length,0);
 await $('localAccountRead').onclick();assert($('localAccountEnabled').disabled);assert(!$('localAccountAdopt').hidden);
 await $('localAccountAdopt').onclick();assert.equal(calls.length,1);
 confirm=true;reply={values:target,enabled:true,backup:{original,source:'adopted'}};
 await $('localAccountAdopt').onclick();assert.equal(calls[calls.length-1].body.action,'adopt');assert.equal(calls[calls.length-1].body.knownPriorConfirmed,true);
 assert(!$('localAccountEnabled').disabled);
 $('localAccountEnabled').checked=false;reply={values:original,enabled:false,backup:null};
 await $('localAccountEnabled').onchange();assert.equal(calls[calls.length-1].body.action,'restore');
 $('localAccountEnabled').checked=true;reply={values:target,enabled:true,backup:{original,source:'observed'}};
 await $('localAccountEnabled').onchange();assert.equal(calls[calls.length-1].body.action,'enable');
 fail=true;await $('localAccountRead').onclick();assert($('localAccountEnabled').disabled);assert.match($('localAccountStatus').textContent,/read settings again/);
 console.log('Local Art account settings: exact typed reads, confirmed actions, durable backup, adoption, partial failure, restore and dashboard passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
