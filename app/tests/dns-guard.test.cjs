'use strict';
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');
const {Guard,validate,applyScript,statusScript,disableScript}=require('../service/local-dns.js').dnsGuard;
const root=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-dnsg-')), bin=path.join(root,'bin'), fw=path.join(root,'fw'), base=path.join(root,'config');
fs.mkdirSync(bin);fs.mkdirSync(fw);
const owner=path.join(root,'lists-owned');
const mock="#!/bin/sh\nset -eu\nname=$(basename \"$0\")\ncase \"$name\" in\n readlink) case \"$1\" in /proc/1/ns/net) echo \"net:[100]\"; exit 0;; *) exit 1;; esac;;\n ip) echo '10.77.0.53 dev eth0 src 10.77.0.2'; exit 0;;\n *-save) echo '# mock firewall backup'; exit 0;;\nesac\ntable=filter\nif [ \"$1\" = -t ]; then table=$2; shift 2; fi\ndir=\"$MOCK_FW/$name-$table\"\nmkdir -p \"$dir\"\nact=$1; chain=$2; shift 2\nfile=\"$dir/$chain\"\nif [ \"$chain\" = OUTPUT ] && [ ! -f \"$file\" ]; then echo '-A OUTPUT -j ACCEPT' > \"$file\"; fi\ncase \"$act\" in\n -S) [ -f \"$file\" ] || exit 1; cat \"$file\";;\n -N) [ ! -e \"$file\" ] || exit 1; : > \"$file\";;\n -A) [ -f \"$file\" ] || exit 1\n     if [ \"$FAIL_DNAT\" = 1 ]; then case \"$*\" in *DNAT*) exit 7;; esac; fi\n     printf '%s\\n' \"-A $chain $*\" >> \"$file\";;\n -I) [ \"$1\" = 1 ]; shift; printf '%s\\n' \"-A $chain $*\" > \"$file.tmp\"; cat \"$file\" >> \"$file.tmp\"; mv \"$file.tmp\" \"$file\";;\n -C) grep -Fx -- \"-A $chain $*\" \"$file\" >/dev/null;;\n -D) grep -Fx -- \"-A $chain $*\" \"$file\" >/dev/null; grep -Fxv -- \"-A $chain $*\" \"$file\" > \"$file.tmp\" || true; mv \"$file.tmp\" \"$file\";;\n -F) [ \"$chain\" != OUTPUT ]; : > \"$file\";;\n -X) [ \"$chain\" != OUTPUT ]; rm \"$file\";;\n *) exit 99;;\nesac\n";
for(const name of ['iptables','ip6tables','iptables-save','ip6tables-save','ip','readlink']){
    fs.writeFileSync(path.join(bin,name),mock,{mode:0o700});
}
let fail=false;
const g=new Guard((cmd,ms)=>{
    const wrapped=Buffer.from(cmd.split(' ')[1],'base64').toString();
    assert(wrapped.startsWith("nsenter -t 1 -m -n -- /bin/sh <<'VETRO_DNS_GUARD'\n"));
    const shell=wrapped.split('\n').slice(1,-2).join('\n').replace('/home/owner/share/vetro/dns-guard',base).replace('/home/owner/share/vetro/dns-lists/owned',owner);
    const r=cp.spawnSync('sh',['-c',shell],{encoding:'utf8',timeout:ms,env:Object.assign({},process.env,{PATH:bin+':'+process.env.PATH,MOCK_FW:fw,FAIL_DNAT:fail?'1':'0'})});
    return Promise.resolve({exit_code:r.status,stdout:r.stdout,stderr:r.stderr,timed_out:!!r.error});
});
const resolver='10.77.0.53';
(async()=>{
    for(const bad of ['8.8.8.8','1.1.1.1','10.1.2.3;echo x','10.1.2.999','010.1.2.3','::1','192.168.1.255',''])assert.throws(()=>validate(bad));
    assert.equal(validate(resolver),resolver);
    for(const script of [statusScript(),applyScript(resolver),disableScript()])assert.equal(cp.spawnSync('sh',['-n'],{input:script}).status,0);
    assert.equal((await g.status()).state,'off');
    const on=await g.apply(true,resolver);
    assert(on.applied);assert.equal(on.resolver,resolver);
    const nat=fs.readFileSync(path.join(fw,'iptables-nat','VETRO_DNSG_N4'),'utf8');
    assert(nat.includes('-p udp --dport 53 -j DNAT --to-destination '+resolver+':53'));
    assert(nat.includes('-p tcp --dport 53 -j DNAT --to-destination '+resolver+':53'));
    assert(fs.readFileSync(path.join(fw,'ip6tables-filter','VETRO_DNSG_F6'),'utf8').includes('-p tcp --dport 53 -j DROP'));
    assert((await g.apply(true,resolver)).applied); // idempotent
    // The verified native filter may add one owned first jump inside the Guard NAT chain.
    const natFile=path.join(fw,'iptables-nat','VETRO_DNSG_N4');
    const listFile=path.join(fw,'iptables-nat','VETRO_DNSL_N4');
    fs.writeFileSync(listFile,'');
    fs.writeFileSync(natFile,'-A VETRO_DNSG_N4 -j VETRO_DNSL_N4\n'+nat);
    assert.equal((await g.status()).state,'partial'); // no owner marker
    fs.writeFileSync(owner,'');
    assert((await g.status()).applied);
    await assert.rejects(g.apply(false),/Disable the native DNS list filter/);
    fs.writeFileSync(natFile,nat);fs.unlinkSync(listFile);fs.unlinkSync(owner);
    assert((await g.status()).applied);

    await assert.rejects(g.apply(true,'10.77.0.54'),/already exist/);
    assert((await g.status()).applied);
    assert.equal((await g.apply(false)).state,'off');
    for(const t of ['iptables-nat','iptables-filter','ip6tables-filter'])assert.equal(fs.readFileSync(path.join(fw,t,'OUTPUT'),'utf8'),'-A OUTPUT -j ACCEPT\n');
    assert(fs.readdirSync(base).filter(x=>x.startsWith('backup.')).length>=2);
    fail=true;
    await assert.rejects(g.apply(true,resolver));
    assert.equal((await g.status()).state,'off'); // rollback after injected DNAT failure
    for(const t of ['iptables-nat','iptables-filter','ip6tables-filter'])assert.equal(fs.readFileSync(path.join(fw,t,'OUTPUT'),'utf8'),'-A OUTPUT -j ACCEPT\n');
    fail=false;
    await g.apply(true,resolver);
    // Simulate volatile kernel rules disappearing on reboot, while the saved choice survives.
    for(const t of ['iptables-nat','iptables-filter','ip6tables-filter']){
        fs.readdirSync(path.join(fw,t)).forEach(x=>fs.unlinkSync(path.join(fw,t,x)));
    }
    assert((await g.restore()).applied);
    await g.apply(false);
    console.log('PASS DNS guard: validation, dual-stack policy, idempotency, backup, rollback and boot restore (simulated firewall)');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(root,{recursive:true,force:true}));

