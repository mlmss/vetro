'use strict';
const assert=require('assert').strict,cp=require('child_process');
const dns=require('../service/local-dns.js'),catalog=require('../service/blocklist.js').profiles();
const netflix='netflix-telemetry',amazon='amazon-telemetry',samsung='samsung-telemetry',manual='example.org';
const hosts=catalog.find(p=>p.id===netflix).entries.map(e=>e.host);
const legacy={enabled:true,domains:[manual,hosts[0]]};
const initial=dns.readConfig(legacy);
assert.deepEqual(initial.customDomains,legacy.domains);
assert.deepEqual(initial.profiles,[]);
assert.deepEqual(dns.config(true,initial.customDomains,[netflix]).domains,[manual,...hosts]);
assert.throws(()=>dns.config(true,[],[]),/Add at least/);
assert.throws(()=>dns.config(false,[],['unknown']),/Invalid filter profile/);
assert.throws(()=>dns.config(false,[],[netflix,netflix]),/Invalid filter profile/);
assert.throws(()=>dns.config(true,['time.samsungcloudsolution.com'],[netflix]),/cannot be blocked/);
assert.throws(()=>dns.readConfig({...initial,profiles:[amazon]}),/do not match/);
const active=dns.config(true,initial.customDomains,[netflix]);
assert.deepEqual(dns.legacyConfig(active,false,active.domains).profiles,[netflix]);
assert.deepEqual(dns.legacyConfig(active,true,active.domains.concat('example.net')).customDomains,[manual,hosts[0],'example.net']);
assert.deepEqual(dns.legacyConfig(active,true,active.domains.filter(d=>d!==hosts[1])).profiles,[]);
assert.deepEqual(dns.config(true,initial.customDomains,[]).domains,legacy.domains);
// Exercise the actual controller through a fake root executor. Verify shell syntax
// and decode its intended writes without executing mounts or touching the host.
let current=legacy,previous=null,applied=true,writes=[],fail=false;
function decodeCommand(cmd){return Buffer.from(cmd.split(' ')[1],'base64').toString('utf8');}
function state(){return {exit_code:0,stdout:JSON.stringify(current)+'__BACKUP__\n'+JSON.stringify(previous)+'__HOSTS__\n'+(applied?'applied':'inactive')+'\n__RESOLVERS__\nnameserver 192.0.2.1\n'};}
const f=new dns.Filter(async(cmd)=>{
 const script=decodeCommand(cmd);
 const syntax=cp.spawnSync('/bin/sh',['-n'],{input:script});assert.equal(syntax.status,0,syntax.stderr.toString());
 if(script.includes('VETRO_DNS_STATUS'))return state();
 writes.push(script);
 if(fail)return {exit_code:1,stderr:'backup failed'};
 const backup=script.match(/echo ([A-Za-z0-9+/=]+) \| base64 -d > .*\/config\.previous\.new/);
 if(backup){previous=JSON.parse(Buffer.from(backup[1],'base64'));assert(script.indexOf('config.previous.json')<script.indexOf('umount /etc/hosts'));}
 const saved=script.match(/echo ([A-Za-z0-9+/=]+) \| base64 -d > .*\/config\.new/);
 current=JSON.parse(Buffer.from(saved[1],'base64'));applied=current.enabled;
 return {exit_code:0,stdout:''};
});
(async()=>{
 let s=await f.status();assert.deepEqual(s.customDomains,legacy.domains);assert(!s.backupAvailable);
 await assert.rejects(f.applyProfiles(true,s.customDomains,[netflix],'stale'),/Reload/);assert.equal(writes.length,0);
 await assert.rejects(f.applyProfiles(true,['bad'],[netflix],s.revision),/Invalid domain/);assert.equal(writes.length,0);
 s=await f.applyProfiles(true,s.customDomains,[netflix],s.revision);
 assert(s.applied);assert(s.backupAvailable);assert.deepEqual(s.profiles,[netflix]);assert.deepEqual(s.domains,[manual,...hosts]);
 assert.deepEqual(previous,initial);
 const before=writes.length;
 s=await f.applyProfiles(true,s.customDomains,s.profiles,s.revision);assert.equal(writes.length,before);
 applied=false;s=await f.restore();assert(s.applied);assert.deepEqual(previous,initial);assert(!writes[writes.length-1].includes('config.previous.new'));
 s=await f.undo(s.revision);assert.deepEqual(s.profiles,[]);assert.deepEqual(s.domains,legacy.domains);
 s=await f.undo(s.revision);assert.deepEqual(s.profiles,[netflix]);assert.deepEqual(s.domains,[manual,...hosts]);
 s=await f.apply(false,s.domains);assert(!s.enabled);assert.deepEqual(s.profiles,[netflix]);assert(!s.applied);
 s=await f.applyProfiles(true,s.customDomains,[samsung,amazon],s.revision);assert(s.applied);assert(s.domains.includes(hosts[0]));assert(!s.domains.includes(hosts[1]));assert(s.domains.includes('unagi-eu.amazon.com'));
 fail=true;await assert.rejects(f.applyProfiles(true,s.customDomains,[netflix],s.revision),/backup failed/);assert.deepEqual((await f.status()).profiles,[samsung,amazon]);assert(!f.busy);
 console.log('DNS profiles: explicit opt-in, legacy migration and compatibility, overlap, protected domains, stale state, backup before mutation, undo, no-op and boot restore passed');
})().catch(e=>{console.error(e);process.exitCode=1;});

// Browser-side opt-in and draft separation: no mutation merely by checking a box.
const vm=require('vm'),html=require('../service/dashboard.js')();
const js=html.slice(html.indexOf('<script>')+8,html.lastIndexOf('</script>'));
new Function(js);
const els={},requests=[],get=id=>els[id]||(els[id]={value:'',checked:false,disabled:false,innerHTML:'',textContent:''});
let allow=false,uiState={...initial,revision:dns.revision(initial),backupAvailable:false,applied:true,resolvers:[]};
const ctx={$:get,SPACES_RE:/\s+/,esc:String,quickData:{},quickReadAt:{},renderQuick(){},uiOperationBusy:{},window:{confirm:()=>allow},api:async(path,p)=>{
 assert.equal(path,'/dns');requests.push(p);
 if(p&&p.action==='profiles'){const c=dns.config(p.enabled,p.customDomains,p.profiles);uiState={...c,revision:dns.revision(c),backupAvailable:true,applied:c.enabled,resolvers:[]};}
 return uiState;
},runUiOperation:async(k,l,t,b,fn)=>fn()};
vm.createContext(ctx);
vm.runInContext(js.slice(js.indexOf('var dnsDirty=false,'),js.indexOf('function loadDns(){')),ctx);
vm.runInContext(js.slice(js.indexOf("['dnsCandidates','dnsObserved'].forEach"),js.indexOf("$('observeDns').onclick")),ctx);
(async()=>{
 ctx.dnsState(uiState);
 assert.equal(get('dnsDomains').value,legacy.domains.join('\n'));
 assert.match(get('dnsProfiles').innerHTML,/Netflix · telemetry/);assert(!get('dnsProfiles').innerHTML.includes('checked '));
 get('dnsProfiles').onchange({target:{dataset:{dnsProfile:netflix},checked:true}});
 assert.equal(requests.length,0);assert.match(get('dnsProfileSummary').textContent,/5 unique domains/);
 await get('saveDns').onclick();assert.equal(requests.length,0);
 allow=true;await get('saveDns').onclick();assert.equal(requests.length,1);assert.equal(requests[0].action,'profiles');assert.equal(requests[0].confirmed,true);assert.equal(requests[0].customDomains.join(','),legacy.domains.join(','));assert.equal(requests[0].profiles.join(','),netflix);
 assert(!get('dnsUndo').disabled);assert.match(get('dnsProfiles').innerHTML,/data-dns-profile="netflix-telemetry" checked/);
 console.log('DNS profile dashboard: staged selection, confirmation and custom-list preservation passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
