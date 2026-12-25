'use strict';
const assert=require('assert').strict,fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');
const n=require('../service/local-dns.js').networkMonitor;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-network-')),bin=path.join(dir,'bin'),base=path.join(dir,'monitor');
fs.mkdirSync(bin);
const sample=[
 '1700000000.001 eth0 Out IP 192.0.2.10.43210 > 8.8.8.8.53: UDP, length 34',
 '1700000001.001 IP 8.8.8.8.53 > 192.0.2.10.43210: UDP, length 55',
 '1700000002.001 IP6 2001:db8::10.555 > 2001:db8::1.443: tcp 20',
 '1700000003.001 IP 192.0.2.10.43210 > 8.8.8.8.53: UDP, length 11',
 '1700000302.001 IP 192.0.2.10.43210 > 8.8.8.8.53: UDP, length 45',
 '1700000302.001 IP 192.0.2.10.123 > 192.0.2.10.456: tcp 0',
 'unparseable PRIVATE-PAYLOAD-NOT-SAVED'
];
fs.writeFileSync(path.join(bin,'ip'),'#!/bin/sh\necho "1: eth0 inet 192.0.2.10/24 scope global eth0"\necho "1: eth0 inet6 2001:db8::10/64 scope global"\n',{mode:0o700});
fs.writeFileSync(path.join(bin,'tcpdump'),'#!/usr/bin/env python3\nimport sys,time\nif "-d" in sys.argv: sys.exit(0)\nfor line in '+JSON.stringify(sample)+': print(line,flush=True)\nwhile True: time.sleep(1)\n',{mode:0o700});
const env={...process.env,PATH:bin+':'+process.env.PATH};
assert.match(n.startScript("1234567890abcdef12345678",30),/nohup \/bin\/sh -c /);
assert.doesNotMatch(n.WORKER,/-f aggregate\.awk/);
const tag='1234567890abcdef12345678';
for(const s of [n.startScript(tag,30),n.clearScript(tag),n.stopScript(tag),n.pageScript(tag,0,250),n.WORKER]){
 const t=cp.spawnSync('sh',['-n'],{input:s,encoding:'utf8'});assert.equal(t.status,0,t.stderr);
}
// Direct parser fixture, including bounded row limit.
function aggregate(maxrows){
 const r=cp.spawnSync('awk',['-v','addresses=192.0.2.10 2001:db8::10','-v','stats='+path.join(dir,'teststats'),'-v','limit='+path.join(dir,'testlimit'),'-v','maxrows='+maxrows,'-v','maxgroups=2048',n.AWK],{input:sample.join('\n')+'\n',encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert(!r.stdout.includes('PRIVATE-PAYLOAD'));return r.stdout.trim().split('\n').map(n.row);
}
const rows=aggregate(30000);assert.equal(rows.length,4);assert(rows.every(Boolean));assert(rows.some(r=>r.peer==='8.8.8.8'&&r.direction==='out'&&r.packets===2&&r.payloadBytes===45));assert(rows.some(r=>r.peer==='2001:db8::1'&&r.port===443));assert.equal(aggregate(1).length,1);assert(fs.existsSync(path.join(dir,'testlimit')));
assert.throws(()=>n.startScript('x;touch /tmp/no',30));assert.throws(()=>n.startScript(tag,999));assert.throws(()=>n.pageScript(tag,0,251));assert.equal(n.row('garbage'),null);
const m=new n.Monitor(async cmd=>{
 const shell=Buffer.from(cmd.split(' ')[1],'base64').toString();
 assert(shell.startsWith("nsenter -t 1 -m -n -- /bin/sh <<'VETRO_NET_MONITOR'\n"));
 const script=shell.split('\n').slice(1,-2).join('\n').replace('/home/owner/share/vetro/network-monitor',base);
 assert.doesNotMatch(script,/iptables|ip6tables|input_keyevent/);
 const r=cp.spawnSync('sh',['-c',script],{encoding:'utf8',timeout:15000,env});
 return {exit_code:r.status,stdout:r.stdout,stderr:r.stderr,timed_out:!!r.error};
});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 assert.equal((await m.status()).state,'idle');
 assert((await m.action({action:'probe'})).ok);
 await assert.rejects(m.action({action:'start',duration:30}));
 const started=await m.action({action:'start',confirmed:true,duration:30});assert(started.active);assert.equal(started.state,'running');
 assert(!fs.existsSync(path.join(base,'session','worker.sh')));assert(!fs.existsSync(path.join(base,'session','aggregate.awk')));
 await assert.rejects(m.action({action:'start',confirmed:true,duration:30}));
 await assert.rejects(m.action({action:'clear',confirmed:true,id:started.id}));
 await m.action({action:'mark',id:started.id,label:'art'});
 await m.action({action:'stop',id:started.id});
 let d;
 for(let i=0;i<15;i++){await pause(400);d=await m.status();if(!d.active)break;}
 assert(!d.active);assert.equal(d.state,'stopped',JSON.stringify({d,workerErr:fs.readFileSync(path.join(base,'session','worker.err'),'utf8'),captureErr:fs.readFileSync(path.join(base,'session','capture.err'),'utf8'),diskState:fs.readFileSync(path.join(base,'session','state'),'utf8')}));assert.equal(d.rows,4);assert.equal(d.markers[0].label,'art');assert(d.stats.unparsed>=1);
 const result=await m.action({action:'page',id:d.id,offset:0,count:250});assert.equal(result.rows.length,4);
 assert(!fs.readFileSync(path.join(base,'session','rows.tsv'),'utf8').includes('PRIVATE-PAYLOAD'));
 assert.equal((await m.action({action:'clear',id:d.id,confirmed:true})).state,'idle');
 console.log('Network monitor: bounded metadata parser, mock detached capture, stop, markers, paging, private storage and clear passed');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
 try{const d=await m.status();if(d.active){await m.action({action:'stop',id:d.id});await pause(3500);}}catch(e){}
 fs.rmSync(dir,{recursive:true,force:true});
});
