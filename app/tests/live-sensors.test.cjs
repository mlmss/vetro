'use strict';
const assert=require('assert'),{Probe,selection,parseOutput}=require('../service/live-sensors');
assert(!selection({action:'sample',confirmed:true,type:'1;evil',index:0}));
assert(!selection({action:'sample',confirmed:false,type:7,index:0}));
assert(!selection({action:'sample',confirmed:true,type:7,index:256}));
assert.throws(()=>parseOutput('{}','list'));
assert.deepStrictEqual(parseOutput('runtime output\n{"mode":"list","sensors":[]}', 'list').sensors,[]);
let calls=0,last;
const probe=new Probe({file:"/tv/path's/SensorProbe.dll",host:()=>'/usr/bin/dotnet',exists:()=>true,execute:(cmd,timeout)=>{calls++;last={cmd,timeout};return Promise.resolve({exit_code:0,stdout:'{"mode":"list","sensors":[]}'})}});
(async()=>{
 await assert.rejects(probe.run({action:'sample',confirmed:false,type:7,index:0}));
 assert.equal(calls,0);
 const a=await probe.run({action:'list'});assert.equal(a.sensors.length,0);assert.equal(last.timeout,8000);
 assert(last.cmd.includes("path'\\''s"));
 const p=new Probe({exists:()=>true,host:()=>'/usr/bin/dotnet',execute:(cmd,timeout)=>{assert(cmd.endsWith('sample 7 0'));assert.equal(timeout,42000);return Promise.resolve({exit_code:0,stdout:'{"mode":"sample","samples":[],"cleanup":{"stop":0,"unset":0,"destroy":0}}'});}});
 const s=await p.run({action:'sample',confirmed:true,type:7,index:0});assert.equal(s.samples.length,0);
 const x=new Probe({exists:()=>false,execute:()=>assert.fail()});await assert.rejects(x.run({action:'list'}),/not packaged/);
 console.log('Live sensor service tests passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
