'use strict';
const assert=require('assert').strict,fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');
const m=require('../service/local-dns.js').dnsLists;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-lists-')),file=path.join(dir,'config.json'),resolver='192.0.2.1',lan='10.1.2.3',tag='a'.repeat(32);
const source=['metrics.example.com','sonar.example.com','samsungcloudsolution.com'];
const src=source.slice().sort(),snapshot={rules:src,hash:m.hash(src.join('\n')),updated:'2026-01-01T00:00:00.000Z'};
const c=m.config({enabled:true,autoRestore:false,sources:{amazon:snapshot},selected:['amazon'],custom:['*.tracker.example.net'],allow:['safe.sonar.example.com','metrics.example.com']});
assert.deepEqual(m.compile(c),{block:['sonar.example.com','tracker.example.net'],allow:['safe.sonar.example.com'],protected:['samsungcloudsolution.com']});
assert.throws(()=>m.rule('foo.example.com; command'));
assert.throws(()=>m.rule('8.8.8.8'));
assert.throws(()=>m.rule('*.com'));
assert.throws(()=>m.textRules('# Number of entries: 2\na.example.com'));
assert.deepEqual(m.textRules('# Number of entries: 2\n*.a.example.com\nb.example.com\n'),['a.example.com','b.example.com']);
assert.throws(()=>m.config({...c,sources:{amazon:{...snapshot,hash:'invalid'}}}),/snapshot/);
const conf=m.runtime(c,lan);
assert(conf.includes('local=/sonar.example.com/'));
assert(conf.includes('server=/safe.sonar.example.com/'+lan));
assert(!conf.includes('local=/samsungcloudsolution.com/'));
assert(conf.includes('no-hosts\n')&&conf.includes('no-resolv\n')&&conf.includes('user=nobody\n'));
assert.throws(()=>m.runtime(c,resolver),/private/);
let scripts=[m.prepared(conf,tag),m.activation(lan,tag),m.stopScript(),m.stopScript(true),m.statusScript(lan),m.statusScript(''),m.startDaemon(tag,m.hash(conf)),m.watchPrepare(tag),m.watchStart(tag)];
for(const s of scripts){let r=cp.spawnSync('sh',['-n'],{input:s});assert.equal(r.status,0,r.stderr.toString());}
const prepare=scripts[0], activate=scripts[1], start=scripts[6];
assert(prepare.indexOf('backup || exit 1')<prepare.indexOf('clean || exit 1'));
assert(prepare.includes('dnsmasq --test')&&!prepare.includes('fw -I "$G"'));
assert(!prepare.includes('nohup /bin/sh -c'));
assert(start.includes('/usr/bin/dnsmasq -C "$B/runtime.conf" -8 "$B/daemon.log"')&&!start.includes('nohup /bin/sh -c')&&!start.includes('dnsmasq -k'));
assert(start.includes('for f in "$B/dnsmasq.pid" "$B/pid"')&&start.includes('identity "$(cat "$f")"'));
assert(m.stopScript(true).includes('for f in "$B/dnsmasq.pid" "$B/pid"')); 
assert(start.includes('Prepared DNS configuration changed')&&start.includes(m.hash(conf))&&!start.includes('runtime.new'));
assert(Buffer.byteLength(start)<5000);
assert(prepare.includes('last=="-C" && $0==file')&&!prepare.includes('nohup /usr/bin/dnsmasq --keep-in-foreground'));

assert(activate.indexOf('fw -A "$N"')<activate.indexOf('fw -I "$G"'));
assert(activate.includes('--cgroup 1447362561')&&!activate.includes('--uid-owner')&&activate.includes('--to-ports 15353')&&activate.includes('unhook'));
assert.deepEqual(m.rootRules(lan).filter(x=>x.includes('--cgroup')),['-p udp --dport 53 -d '+lan+' -m cgroup --cgroup 1447362561 -j RETURN','-p tcp --dport 53 -d '+lan+' -m cgroup --cgroup 1447362561 -j RETURN']);
assert(start.indexOf('echo $$ > "$CG/cgroup.procs"')<start.indexOf('/usr/bin/dnsmasq -C'));
assert(start.indexOf('/usr/bin/dnsmasq -C')<start.lastIndexOf('echo $$ > "$oldcg/cgroup.procs"'));
assert(start.includes('DNS class ID already in use')&&start.includes('DNS process group collision'));
assert(activate.indexOf('watchok && classified && guard')<activate.indexOf('fw -I "$G"'));
assert(scripts[8].includes('systemd-run --unit=vetro-dns-watch-'+tag)&&scripts[8].includes('watchok && classified && guard'));
assert(!activate.includes('systemd-run')&&!activate.includes('setsid /bin/sh')&&!activate.includes('nohup /bin/sh -c'));
assert(!scripts[7].includes('fw -I "$G"')&&!scripts[8].includes('fw -I "$G"'));
assert(!m.stopScript(true).includes('systemctl stop'));
const worker=Buffer.from(scripts[7].match(/echo ([A-Za-z0-9+/=]+) \| base64 -d > "\$B\/watch.in"/)[1],'base64').toString();
assert.equal(cp.spawnSync('sh',['-n'],{input:worker}).status,0);
assert(worker.includes('if ! classified || ! guard; then unhook'));
assert(m.stopScript(true).includes('cgclean || return 1')); 
assert(!activate.includes('iptables -F OUTPUT')&&!activate.includes('8.8.8.8'));
assert(scripts[2].indexOf('backup || exit 1')<scripts[2].lastIndexOf('clean'));
assert(!scripts[3].includes('backup || exit 1'));
const p=m.packet('vetro-list-health.invalid',1234);
assert.equal(p.readUInt16BE(0),1234);assert(!m.answer(p,1234,'health'));
const answer=Buffer.alloc(16);answer.writeUInt16BE(1234);answer[2]=0x81;answer.writeUInt16BE(1,6);Buffer.from([127,0,0,42]).copy(answer,12);assert(m.answer(answer,1234,'health'));assert(!m.answer(answer,1235,'health'));
answer[3]=3;answer.writeUInt16BE(0,6);assert(m.answer(answer,1234,'block'));
let active=false,running=false,digest='',guard=true,commands=[],probes=[],badProbe=false,badStart=false,watchReady=false,badWatch=false;
const l=new m.Lists({file,guard:{status:async()=>({applied:guard,resolver:lan})},probe:async(host,port,upstream)=>{probes.push({host,port,upstream});if(badProbe===true||badProbe==='post'&&port===53)throw Error('probe failed');},execute:async(w)=>{
 assert(Buffer.byteLength(w)<64000);let s=Buffer.from(w.split(' ')[1],'base64').toString();commands.push(s);
 assert.equal(cp.spawnSync('sh',['-n'],{input:s}).status,0);
 if(s.includes('echo running='))return {exit_code:0,stdout:'running='+(running?1:0)+'\nhook='+(active?1:0)+'\nchain='+(active?1:0)+'\nowned='+(running?1:0)+'\ndigest='+digest+'\nverified='+(active?1:0)+'\n'};
 if(s.includes('dnsmasq --test')){assert(!s.includes('nohup /bin/sh -c'));running=false;active=false;watchReady=false;digest=m.hash(conf);return {exit_code:0,stdout:''};}
 if(s.includes('/usr/bin/dnsmasq -C "$B/runtime.conf" -8 "$B/daemon.log"')){assert(!running&&!active&&digest===m.hash(conf));assert(!s.includes('dnsmasq --test'));if(badStart)return {exit_code:1,stdout:'startup step',stderr:'startup failed'};running=true;return {exit_code:0,stdout:''};}
 if(s.includes('base64 -d > "$B/watch.in"')){assert(running&&!active);watchReady=false;return {exit_code:0,stdout:''};}
 if(s.includes('systemd-run --unit=vetro-dns-watch-')){assert(running&&!active);if(badWatch)return {exit_code:124,timed_out:true,stdout:''};watchReady=true;return {exit_code:0,stdout:''};}
 if(s.includes('fw -I "$G" 1')){assert(running&&watchReady);assert(probes.some(x=>x.port===15353));active=true;return {exit_code:0,stdout:''};}
 if(s.includes('if hook || chain; then exit 1')){running=false;active=false;watchReady=false;return {exit_code:0,stdout:''};}
 throw Error('unexpected script');
}});
(async()=>{
 let s=await l.status();assert(!s.runtime.active);assert(!s.config.enabled);
 await assert.rejects(l.action({action:'save',revision:'stale',confirmed:true,config:c}),/reload/);
 await assert.rejects(l.action({action:'save',revision:s.revision,config:c}),/confirmation/);
 s=await l.action({action:'test',revision:s.revision,confirmed:true,config:c});
 assert(!s.runtime.hook&&!s.config.enabled&&!running);assert.equal(probes.length,1);
 s=await l.action({action:'save',revision:s.revision,confirmed:true,config:c});assert(s.runtime.active&&s.config.enabled);assert.equal(probes[2].host,lan);assert.equal(probes[2].port,53);assert.equal(probes[2].upstream,true);
 assert.deepEqual(JSON.parse(fs.readFileSync(file+'.previous')),m.empty());
 let n=commands.length;s=await l.action({action:'save',revision:s.revision,confirmed:true,config:c});assert(s.runtime.active);assert(!commands.slice(n).some(x=>x.includes('dnsmasq --test')));
 await assert.rejects(l.action({action:'test',revision:s.revision,confirmed:true,config:c}),/Disable/);
 s=await l.action({action:'disable',confirmed:true});assert(!s.runtime.active&&!s.config.enabled);
 s=await l.action({action:'undo',revision:s.revision,confirmed:true});assert(s.runtime.active);
 s=await l.action({action:'disable',confirmed:true});
 badStart=true;await assert.rejects(l.action({action:'test',revision:s.revision,confirmed:true,config:c}),/Daemon startup: exit 1: startup step \| startup failed; DNS Guard fallback restored/);assert(!running&&!active);badStart=false;
 badWatch=true;await assert.rejects(l.action({action:'save',revision:s.revision,confirmed:true,config:c}),/Watchdog start: Root command timed out; exit 124:.*DNS Guard fallback restored/);assert(!running&&!active);badWatch=false;
 badProbe=true;await assert.rejects(l.action({action:'save',revision:s.revision,confirmed:true,config:c}),/fallback restored/);assert(!active&&!running);assert(!(await l.status()).config.enabled);
 badProbe='post';await assert.rejects(l.action({action:'save',revision:s.revision,confirmed:true,config:c}),/fallback restored/);assert(!active&&!running);assert(!(await l.status()).config.enabled);
 badProbe=false;guard=false;await assert.rejects(l.action({action:'save',revision:s.revision,confirmed:true,config:c}),/Guard/);assert(!running&&!active);
 console.log('Native DNS lists: suffix/allow rules, protected domains, bounded input, shell syntax, isolated probe, backup, undo, no-op, guard prerequisite, abort and fallback passed');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
