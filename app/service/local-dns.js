'use strict';
var blocklist=require('./blocklist.js');
// Regular expressions compiled once at module load, not on every call.
var DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
var IPV4_RE = /^\d+(?:\.\d+){3}$/;
var LOCALHOST_RE = /(?:^|\.)localhost$/;
var APPLIED_LINE_RE = /^\s*applied/;
var NAMESERVER_LINE_RE = /^nameserver\s/;
var SPACES_RE = /\s+/;
var NAMESPACE_SKIP_RE = /^skipped_namespace:/;
var DNS_QUERY_RE = /\b(A|AAAA)\? ([a-zA-Z0-9_.-]+)\./;
var BASE='/home/owner/share/vetro/dns',MARKER='# VETRO LOCAL DOMAIN FILTER';
function wrap(s){return 'echo '+Buffer.from(s).toString('base64')+' | base64 -d | sh';}
function validate(domains){if(!Array.isArray(domains)||domains.length>500)throw Error('At most 500 domains');var out=[];domains.forEach(function(d){if(typeof d!=='string')throw Error('Invalid domain');d=d.toLowerCase().trim();if(d.length>253||d.indexOf('.')<0||!d.split('.').every(function(l){return DOMAIN_LABEL_RE.test(l)})||IPV4_RE.test(d)||LOCALHOST_RE.test(d))throw Error('Invalid domain: '+d);var need=blocklist.essential(d);if(need)throw Error(d+' cannot be blocked: '+need.reason);if(out.indexOf(d)<0)out.push(d)});return out;}
function check(r){if(!r||r.exit_code!==0||r.timed_out)throw Error((r&&(r.stderr||r.stdout))||'Local filter unavailable');return r.stdout||'';}
var crypto=require('crypto');
function profileIds(ids){
    var known=blocklist.profiles().map(function(p){return p.id;});
    if(!Array.isArray(ids)||ids.length>known.length||ids.some(function(id){return known.indexOf(id)<0;})||new Set(ids).size!==ids.length)throw Error('Invalid filter profile selection');
    return known.filter(function(id){return ids.indexOf(id)>=0;});
}
function profileHosts(ids){return blocklist.profiles().filter(function(p){return ids.indexOf(p.id)>=0;}).reduce(function(a,p){return a.concat(p.entries.map(function(e){return e.host;}));},[]);}
function config(enabled,custom,profiles){
    if(typeof enabled!=='boolean')throw Error('Invalid state');
    custom=validate(custom);profiles=profileIds(profiles);
    var domains=validate(custom.concat(profileHosts(profiles)).filter(function(d,i,a){return a.indexOf(d)===i;}));
    if(enabled&&!domains.length)throw Error('Add at least one domain or profile');
    return {enabled:enabled,domains:domains,customDomains:custom,profiles:profiles};
}
function sameList(a,b){return a.length===b.length&&a.every(function(d){return b.indexOf(d)>=0;});}
function readConfig(c){
    if(!c||typeof c.enabled!=='boolean')throw Error('Saved filter configuration unreadable');
    var flat=validate(c.domains);
    if(c.customDomains===undefined&&c.profiles===undefined)return config(c.enabled,flat,[]);
    var next=config(c.enabled,c.customDomains,c.profiles);
    if(!sameList(flat,next.domains))throw Error('Saved filter profiles do not match effective domains');
    return next;
}
function revision(c){return crypto.createHash('sha256').update(JSON.stringify(c)).digest('hex');}
function legacyConfig(current,enabled,domains){
    // Flat-list callers (Quick settings, firmware and telemetry controls) keep
    // profile ownership unless they explicitly remove a member of that profile.
    domains=validate(domains);
    var profiles=current.profiles.filter(function(id){return profileHosts([id]).every(function(d){return domains.indexOf(d)>=0;});});
    var covered=profileHosts(profiles);
    var custom=domains.filter(function(d){return current.customDomains.indexOf(d)>=0||covered.indexOf(d)<0;});
    return config(enabled,custom,profiles);
}
function Filter(execute){this.execute=execute;this.busy=false;}
// A missing folder means the old filter has never been used.
Filter.prototype.neverUsed=function(){try{require('fs').statSync(BASE);return false;}catch(e){return !!e&&e.code==='ENOENT';}};
Filter.prototype.status=function(){return this.execute(wrap('nsenter -t 1 -m -- /bin/sh <<\'VETRO_DNS_STATUS\'\nif [ -f '+BASE+'/config.json ]; then cat '+BASE+'/config.json; else echo \'{"enabled":false,"domains":[]}\'; fi\necho __BACKUP__\nif [ -f '+BASE+'/config.previous.json ]; then cat '+BASE+'/config.previous.json; else echo null; fi\necho __HOSTS__\nif grep -q "'+MARKER+'" /etc/hosts && grep -q " /etc/hosts " /proc/mounts; then echo applied; else echo inactive; fi\necho __RESOLVERS__\ncat /etc/resolv.conf\nVETRO_DNS_STATUS'),5000).then(function(r){
    var s=check(r).split('__HOSTS__'),raw=s[0].split('__BACKUP__'),c=readConfig(JSON.parse(raw[0])),parts=(s[1]||'').split('__RESOLVERS__'),previous=null;
    try{var saved=JSON.parse(raw[1]||'null');if(saved!==null)previous=readConfig(saved);}catch(e){/* never restore an unreadable backup */}
    return Object.assign({},c,{revision:revision(c),backupAvailable:!!previous,previous:previous,applied:APPLIED_LINE_RE.test(parts[0]),resolvers:(parts[1]||'').split('\n').filter(function(l){return NAMESERVER_LINE_RE.test(l)}).map(function(l){return l.trim().split(SPACES_RE)[1]}),scope:'Exact domains through system resolver; custom DNS, cached addresses and direct IP connections can bypass this filter.'});
});};
Filter.prototype.withLock=function(fn){var self=this;if(this.busy)return Promise.reject(Error('Filter change already in progress'));this.busy=true;return Promise.resolve().then(function(){return self.status();}).then(fn).finally(function(){self.busy=false;});};
Filter.prototype.apply=function(enabled,domains){var self=this;return this.withLock(function(s){return self.change(s,legacyConfig(s,enabled,domains),true);});};
Filter.prototype.applyProfiles=function(enabled,custom,profiles,expected){
    var self=this;return this.withLock(function(s){if(expected!==s.revision)throw Error('Filter settings changed. Reload before saving.');return self.change(s,config(enabled,custom,profiles),true);});
};
Filter.prototype.undo=function(expected){
    var self=this;return this.withLock(function(s){if(expected!==s.revision)throw Error('Filter settings changed. Reload before restoring.');if(!s.previous)throw Error('No readable previous configuration');return self.change(s,s.previous,true);});
};
Filter.prototype.change=function(before,next,backup){
    var self=this,enabled=next.enabled,domains=next.domains;
    var changed=before.revision!==revision(next);
    if(!changed&&!!before.applied===enabled)return Promise.resolve(before);
    var encoded=Buffer.from(JSON.stringify(next)).toString('base64'),prior=Buffer.from(JSON.stringify(readConfig(before))).toString('base64'),hosts=Buffer.from(MARKER+'\n'+domains.map(function(d){return '0.0.0.0 '+d+'\n:: '+d}).join('\n')+'\n').toString('base64');
    function allNamespaces(inner){return 'seen=""\nfor f in /proc/[0-9]*/ns/mnt; do\n ns=$(readlink "$f") || continue\n case "|$seen|" in *"|$ns|"*) continue;; esac\n seen="$seen|$ns"\n pid=${f#/proc/}; pid=${pid%%/*}\n [ -x /proc/"$pid"/root/bin/sh ] || continue\n nsenter -t "$pid" -m -- /bin/sh -c '+ "'"+inner+"'"+' || { [ ! -d /proc/"$pid" ] || echo skipped_namespace:"$pid"; }\ndone\n';}
    var remove='if grep -q "'+MARKER+'" /etc/hosts && grep -q " /etc/hosts " /proc/mounts; then umount /etc/hosts; fi';
    var script='set -e\numask 077\nmkdir -p '+BASE+'\nchmod 700 '+BASE+'\n';
    // Snapshot the initial legacy or profile configuration before touching mounts.
    // Boot reapplication never replaces the last manual backup.
    if(backup&&changed)script+='echo '+prior+' | base64 -d > '+BASE+'/config.previous.new\nmv '+BASE+'/config.previous.new '+BASE+'/config.previous.json\n';
    script+=allNamespaces(remove);
    if(enabled)script+='nsenter -t 1 -m -- cat /etc/hosts > '+BASE+'/hosts.original\ncp '+BASE+'/hosts.original '+BASE+'/hosts.filtered\necho '+hosts+' | base64 -d >> '+BASE+'/hosts.filtered\nchmod 644 '+BASE+'/hosts.filtered\n'+allNamespaces('if grep -q " /etc/hosts " /proc/mounts; then grep -q "'+MARKER+'" /etc/hosts && exit 0; echo "hosts managed by another component"; exit 1; fi; mount --bind '+BASE+'/hosts.filtered /etc/hosts');
    script+='echo '+encoded+' | base64 -d > '+BASE+'/config.new\nmv '+BASE+'/config.new '+BASE+'/config.json\n';
    return this.execute(wrap(script),25000).then(function(r){var output=check(r);return self.status().then(function(s){
        if(s.revision!==revision(next))throw Error('Filter configuration not confirmed');
        s.namespaceWarnings=output.split('\n').filter(function(l){return NAMESPACE_SKIP_RE.test(l)});return s;
    });});
};
Filter.prototype.restore=function(){var self=this;return this.withLock(function(s){return s.enabled&&!s.applied?self.change(s,readConfig(s),false):s;});};
// The capture ends with the script's own interrupt after 6 s. tcpdump normally exits 0 on it; 130 (ended by that interrupt before
// its handler ran) still leaves a good capture, so it is not a failure (#250). Any other exit code is.
Filter.prototype.observe=function(){
var script="command -v tcpdump >/dev/null 2>&1 || { echo 'tcpdump unavailable' >&2; exit 127; }\nO=$(mktemp /tmp/vetro-dns.XXXXXX) || exit 1\nE=$O.err\ntrap 'rm -f \"$O\" \"$E\"' EXIT\ntcpdump -nn -l -i any -c 60 'udp dst port 53' >\"$O\" 2>\"$E\" &\np=$!\n(sleep 6; kill -INT \"$p\" 2>/dev/null) &\nw=$!\nwait \"$p\"; rc=$?\nkill \"$w\" 2>/dev/null; wait \"$w\" 2>/dev/null\n[ \"$rc\" -eq 130 ] && rc=0\ncat \"$O\"\ncat \"$E\" >&2\nexit \"$rc\"";
return this.execute(wrap(script),12000).then(function(r){var out=[];check(r).split('\n').forEach(function(l){var m=DNS_QUERY_RE.exec(l);if(m&&out.indexOf(m[2].toLowerCase())<0)out.push(m[2].toLowerCase())});return {domains:out,seconds:6,note:'UDP DNS only, in the capture namespace. No requests observed does not mean no traffic.'};});};

module.exports={Filter:Filter,validate:validate,config:config,readConfig:readConfig,legacyConfig:legacyConfig,revision:revision};

// Separate DNS Guard implementation; bundled in the DNS service to stay within the 0.7.0 updater command-size limit.
module.exports.dnsGuard=(function(){
'use strict';
// Experimental DNS interception for the TV's initial network namespace only.
// No firmware changes; only Vetro-owned chains, and only after explicit opt-in.
var fs=require('fs');
var BASE='/home/owner/share/vetro/dns-guard';
var NAT='VETRO_DNSG_N4', V4='VETRO_DNSG_F4', V6='VETRO_DNSG_F6';
function validate(value) {
    if(typeof value!=='string'||!/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(value))throw Error('Enter a private IPv4 resolver address');
    var a=value.split('.').map(Number);
    if(a.some(function(x){return x>255;})||!(a[0]===10||a[0]===172&&a[1]>=16&&a[1]<=31||a[0]===192&&a[1]===168)||a[3]===0||a[3]===255)throw Error('Enter a private IPv4 resolver address (not a network or broadcast address)');
    return value;
}
function wrap(script) {
    return 'echo '+Buffer.from("nsenter -t 1 -m -n -- /bin/sh <<'VETRO_DNS_GUARD'\n"+script+"\nVETRO_DNS_GUARD\n").toString('base64')+' | base64 -d | sh';
}
function out(r) {
    if(!r||r.exit_code!==0||r.timed_out)throw Error((r&&(r.stderr||r.stdout))||'DNS guard root command failed');
    return r.stdout||'';
}
function rules() {
    var nat=[],f4=[],f6=[];
    ['udp','tcp'].forEach(function(p){
        var dns='-p '+p+' --dport 53';
        nat.push(dns+' -d 127.0.0.0/8 -j RETURN',dns+' -d "$resolver" -j RETURN',dns+' -j DNAT --to-destination "$resolver":53');
        f4.push(dns+' -o lo -d 127.0.0.0/8 -j RETURN',dns+' -d "$resolver" -j RETURN',dns+' -j DROP','-p '+p+' --dport 853 -j DROP');
        f6.push(dns+' -o lo -d ::1/128 -j RETURN',dns+' -j DROP','-p '+p+' --dport 853 -j DROP');
    });
    return [{cmd:'iptables -t nat',chain:NAT,rules:nat},{cmd:'iptables -t filter',chain:V4,rules:f4},{cmd:'ip6tables -t filter',chain:V6,rules:f6}];
}
var PRE='B='+BASE+'\n'+
    'available() {\n'+
    '  command -v iptables >/dev/null && command -v ip6tables >/dev/null && command -v iptables-save >/dev/null && command -v ip6tables-save >/dev/null && command -v ip >/dev/null && iptables -t nat -S OUTPUT >/dev/null && iptables -t filter -S OUTPUT >/dev/null && ip6tables -t filter -S OUTPUT >/dev/null\n}\n'+
    'present() {\n'+rules().map(function(t){return '  '+t.cmd+' -S '+t.chain+' >/dev/null 2>&1';}).join(' ||\n')+'\n}\n'+
    'verify() {\n'+rules().map(function(t){
        return '  [ "$('+t.cmd+' -S OUTPUT | awk \'/^-A / {print;exit}\')" = "-A OUTPUT -j '+t.chain+'" ] &&\n'+
            (t.chain===NAT?'  { [ "$('+t.cmd+' -S '+t.chain+' | grep -c \'^-A \')" = '+t.rules.length+' ] || { [ -f /home/owner/share/vetro/dns-lists/owned ] && [ "$('+t.cmd+' -S '+t.chain+' | awk \'/^-A / {print;exit}\')" = "-A '+t.chain+' -j VETRO_DNSL_N4" ] && [ "$('+t.cmd+' -S '+t.chain+' | grep -c \'^-A \')" = '+(t.rules.length+1)+' ]; }; } &&\n':'  [ "$('+t.cmd+' -S '+t.chain+' | grep -c \'^-A \')" = '+t.rules.length+' ] &&\n')+
            t.rules.map(function(r){return '  '+t.cmd+' -C '+t.chain+' '+r+' >/dev/null 2>&1';}).join(' &&\n');
    }).join(' &&\n')+'\n}\n'+
    'remove_owned() {\n  rc=0\n'+rules().map(function(t){
        return '  if '+t.cmd+' -S '+t.chain+' >/dev/null 2>&1; then\n'+
            '    while '+t.cmd+' -S OUTPUT | grep -Fx -- "-A OUTPUT -j '+t.chain+'" >/dev/null; do '+t.cmd+' -D OUTPUT -j '+t.chain+' || { rc=1; break; }; done\n'+
            '    '+t.cmd+' -F '+t.chain+' && '+t.cmd+' -X '+t.chain+' || rc=1\n  fi';
    }).join('\n')+'\n  return "$rc"\n}\n'+
    'backup() {\n  umask 077\n  mkdir -p "$B" && chmod 700 "$B" || return 1\n  snap=$(mktemp -d "$B/backup.XXXXXX") || return 1\n'+
    '  iptables-save -c > "$snap/iptables.save" && ip6tables-save -c > "$snap/ip6tables.save" || return 1\n'+
    '  if [ -f "$B/desired" ]; then cp "$B/desired" "$snap/desired" || return 1; fi\n}\n';
function statusScript() {
    return PRE+'resolver=""\n[ ! -f "$B/desired" ] || resolver=$(cat "$B/desired") || exit 1\n'+
        'printf "resolver=%s\\n" "$resolver"\n'+
        'if ! available 2>/dev/null; then echo state=unavailable; exit 0; fi\n'+
        'if present; then\n'+
        '  if [ -f "$B/owned" ] && [ -n "$resolver" ] && verify 2>/dev/null; then echo state=applied; else echo state=partial; fi\n'+
        'else echo state=off; fi\n'+
        'ns=$(readlink /proc/1/ns/net) || exit 1\n'+
        'for f in /proc/[0-9]*/ns/net; do readlink "$f" 2>/dev/null; done | sort -u | while read -r n; do [ "$n" = "$ns" ] || echo other_namespace; done\n';
}
function applyScript(resolver) {
    var create=rules().slice(1).concat(rules().slice(0,1)); // Filter first, then DNAT.
    return PRE+'set -e\nresolver='+validate(resolver)+'\n'+
        'available || { echo "Required IPv4/IPv6 firewall tools unavailable" >&2; exit 1; }\n'+
        'if present; then echo "Guard chains already exist; disable the guard before changing its resolver" >&2; exit 1; fi\n'+
        'route=$(ip -4 route get "$resolver") || exit 1\n'+
        'case "$route" in *" via "*|local\\ *) echo "Resolver must be directly reachable on the LAN, not this TV" >&2; exit 1;; esac\n'+
        'backup || { echo "Firewall backup failed; nothing changed" >&2; exit 1; }\n'+
        'touch "$B/owned"\n'+
        'rollback() { rc=$?; trap - EXIT; if [ "$rc" -ne 0 ]; then remove_owned || echo "Rollback incomplete; disable guard manually" >&2; fi; exit "$rc"; }\n'+
        'trap rollback EXIT\ntrap "exit 1" HUP INT TERM\n'+
        create.map(function(t){return t.cmd+' -N '+t.chain+'\n'+t.rules.map(function(r){return t.cmd+' -A '+t.chain+' '+r;}).join('\n')+'\n'+t.cmd+' -I OUTPUT 1 -j '+t.chain;}).join('\n')+'\n'+
        'verify || { echo "Firewall rule verification failed" >&2; exit 1; }\n'+
        'printf "%s\\n" "$resolver" > "$B/desired.new"\nmv "$B/desired.new" "$B/desired"\ntrap - EXIT HUP INT TERM\n';
}
function disableScript() {
    return PRE+'set -e\navailable || { echo "Firewall unavailable; removal cannot be verified" >&2; exit 1; }\n'+
        'if present && [ ! -f "$B/owned" ]; then echo "Guard chain name collision; no rules removed" >&2; exit 1; fi\n'+
        'if iptables -t nat -S VETRO_DNSL_N4 >/dev/null 2>&1; then echo "Disable the native DNS list filter before disabling DNS Guard" >&2; exit 1; fi\n'+
        'backup || { echo "Firewall backup failed; nothing changed" >&2; exit 1; }\n'+
        'rm -f "$B/desired" "$B/desired.new"\n'+
        'if [ -f "$B/owned" ]; then remove_owned; fi\n'+
        'if present; then echo "Guard rules remain" >&2; exit 1; fi\nrm -f "$B/owned"\n';
}
function Guard(execute) {this.execute=execute;this.busy=false;}
Guard.prototype.neverUsed=function(){try{fs.statSync(BASE);return false;}catch(e){return !!e&&e.code==='ENOENT';}};
Guard.prototype.status=function(){
    return this.execute(wrap(statusScript()),20000).then(function(r){
        var lines=out(r).split('\n'), resolver='',state='',other=0;
        lines.forEach(function(l){if(l.indexOf('resolver=')===0)resolver=l.slice(9);else if(l.indexOf('state=')===0)state=l.slice(6);else if(l==='other_namespace')other++;});
        if(resolver)validate(resolver);
        if(['off','applied','partial','unavailable'].indexOf(state)<0)throw Error('DNS guard status unreadable');
        return {enabled:!!resolver,resolver:resolver,state:state,applied:state==='applied',otherNamespaces:other,scope:'Initial network namespace only; TCP/UDP 53 and 853; not DoH or direct application IP traffic.'};
    });
};
Guard.prototype.apply=function(enabled,resolver){
    var self=this;
    if(this.busy)return Promise.reject(Error('DNS guard change already in progress'));
    try{if(typeof enabled!=='boolean')throw Error('Invalid state');if(enabled)validate(resolver);}catch(e){return Promise.reject(e);}
    this.busy=true;
    return this.change(enabled,resolver).finally(function(){self.busy=false;});
};
Guard.prototype.change=function(enabled,resolver){
    var self=this;
    return this.status().then(function(s){
        if(enabled&&s.applied&&s.resolver===resolver)return s;
        if(!enabled&&!s.enabled&&s.state==='off')return s;
        if(s.state==='unavailable')throw Error('Required firewall tools unavailable');
        return self.execute(wrap(enabled?applyScript(resolver):disableScript()),60000).then(function(r){
            out(r);return self.status();
        }).then(function(next){
            if(enabled?(!next.applied||next.resolver!==resolver):(next.enabled||next.state!=='off'))throw Error('DNS guard change not verified');
            return next;
        });
    });
};
Guard.prototype.restore=function(){
    var self=this;
    if(this.busy)return Promise.reject(Error('DNS guard busy'));
    this.busy=true;
    return this.status().then(function(s){return s.enabled&&s.state==='off'?self.change(true,s.resolver):s;}).finally(function(){self.busy=false;});
};
return {Guard:Guard,validate:validate,statusScript:statusScript,applyScript:applyScript,disableScript:disableScript};
}());

// Passive bounded Network Monitor, independent of both DNS filters.
// Kept in the DNS service to avoid adding a file to old updater command lists.
module.exports.networkMonitor=(function(){
'use strict';
var net=require('net'),crypto=require('crypto');
var AWK="# Only numeric IP, port, direction, protocol, timestamps and counts are emitted.\n# Never write the input line or any application data.\nBEGIN {\n  OFS=\"\\t\"; n=split(addresses,a,\" \"); for(i=1;i<=n;i++) local[tolower(a[i])]=1;\n  bucket=-1; packets=0; invalid=0; overflow=0; rows=0; capped=0;\n}\nfunction stat() {\n  print packets,invalid,overflow,rows > stats; close(stats);\n}\nfunction flush( k,v) {\n  for(k in hits) {\n    if(rows>=maxrows){capped=1;break}\n    split(k,v,SUBSEP);\n    print bucket, v[1],v[2],v[3],v[4],first[k],last[k],hits[k],sizes[k];\n    rows++;\n  }\n  fflush(); stat();\n  for(k in hits){delete hits[k];delete sizes[k];delete first[k];delete last[k]}\n  groups=0;\n  if(capped){print \"row-limit\" > limit;close(limit)}\n}\nfunction endpoint(s, p) {\n  p=s; sub(/^.*\\./,\"\",p);\n  if(p !~ /^[0-9]+$/ || p+0>65535 || p+0<0)return \"\";\n  sub(/\\.[0-9]+$/,\"\",s);\n  if(length(s)>45 || s !~ /^[0-9A-Fa-f:.]+$/ || s !~ /[.:]/)return \"\";\n  eport=p+0;return tolower(s);\n}\n{\n  if($1 !~ /^[0-9]+(\\.[0-9]+)?$/){invalid++;next}\n  i=2;while(i<=NF && $i!=\"IP\" && $i!=\"IP6\")i++;\n  if(i+4>NF || $(i+2)!=\">\"){invalid++;next}\n  src=endpoint($(i+1));sp=eport;\n  target=$(i+3);sub(/:$/,\"\",target);\n  dst=endpoint(target);dp=eport;\n  if(src==\"\" || dst==\"\"){invalid++;next}\n  if((src in local) && !(dst in local)){dir=\"out\";peer=dst;port=dp}\n  else if((dst in local) && !(src in local)){dir=\"in\";peer=src;port=sp}\n  else next;\n  proto=tolower($(i+4));sub(/,$/,\"\",proto);\n  if(proto!=\"tcp\" && proto!=\"udp\"){invalid++;next}\n  size=0;\n  if(proto==\"tcp\" && $(i+5) ~ /^[0-9]+$/)size=$(i+5)+0;\n  else if(proto==\"udp\" && $(i+5)==\"length\" && $(i+6) ~ /^[0-9]+$/)size=$(i+6)+0;\n  if(size>65535)size=0;\n  t=int($1); b=int(t/300)*300;\n  if(bucket!=-1 && b!=bucket){flush();if(capped)exit}\n  bucket=b;packets++;\n  k=dir SUBSEP proto SUBSEP peer SUBSEP port;\n  if(!(k in hits)){\n    if(groups>=maxgroups){overflow++;next}\n    groups++;first[k]=t;hits[k]=0;sizes[k]=0;\n  }\n  hits[k]++;sizes[k]+=size;last[k]=t;\n}\nEND {if(!capped && bucket!=-1)flush();else stat()}\n";
var WORKER="#!/bin/sh\n# Detached capture with no packet files; the FIFO passes text to the bounded parser.\nset -u\numask 077\nD=\"$1\"; id=\"$2\"; duration=\"$3\"; awkProgram=\"$4\"\ncd \"$D\" || exit 1\ncap=\"\"; parser=\"\"; stopped=0\nfinish(){\n  trap - TERM INT HUP EXIT\n  if [ -n \"$cap\" ]; then kill -TERM \"$cap\" 2>/dev/null || :; wait \"$cap\" 2>/dev/null || :; fi\n  if [ -n \"$parser\" ]; then wait \"$parser\" 2>/dev/null || :; fi\n  rm -f fifo\n  date +%s > ended\n  if [ -f limit ]; then echo limit > state\n  elif [ \"$stopped\" = 1 ]; then echo stopped > state\n  elif [ \"$stopped\" = 2 ]; then echo complete > state\n  else echo interrupted > state; fi\n}\ntrap 'stopped=1; exit 0' TERM INT HUP\ntrap finish EXIT\naddresses=$(cat addresses) || exit 1\nmkfifo fifo || exit 1\nawk -v addresses=\"$addresses\" -v stats=stats -v limit=limit -v maxrows=30000 -v maxgroups=2048 \"$awkProgram\" < fifo > rows.tsv &\nparser=$!\ntcpdump -i any -p -nn -q -tt -l -s 96 'tcp or udp' > fifo 2> capture.err &\ncap=$!\necho running > state\n# Bound by monotonic uptime, not the TV's wall clock or browser lifetime.\nstart=$(awk '{print int($1)}' /proc/uptime)\nwhile kill -0 \"$cap\" 2>/dev/null && kill -0 \"$parser\" 2>/dev/null; do\n  [ ! -f stop ] || { stopped=1; break; }\n  now=$(awk '{print int($1)}' /proc/uptime)\n  if [ \"$((now-start))\" -ge \"$duration\" ]; then stopped=2; break; fi\n  # The diagnostic sidecar is capped independently.\n  [ \"$(wc -c < capture.err)\" -le 16384 ] || break\n  sleep 2\ndone\nexit 0\n";
var BASE='/home/owner/share/vetro/network-monitor';
var DURATIONS=[30,300,3600,86400,172800,259200];
var MARKS=['art','art-sleep','kodi','standby','startup','app','other'];
var PRE=[
 'umask 077',
 'B='+BASE+'; D="$B/session"',
 '[ ! -L "$B" ] && [ ! -L "$D" ] || { echo "Monitor path is a symlink" >&2; exit 1; }',
 'active(){',
 '  [ -f "$D/id" ] && [ -f "$D/pid" ] || return 1',
 '  pid=$(cat "$D/pid"); tag=$(cat "$D/id")',
 '  case "$pid" in ""|*[!0-9]*) return 1;; esac',
 '  case "$tag" in ""|*[!0-9a-f]*) return 1;; esac',
 '  [ -r /proc/"$pid"/cmdline ] || return 1',
 '  ( tr "\\000" "\\n" </proc/"$pid"/cmdline | grep -Fx "vetro-network-monitor-worker" >/dev/null || tr "\\000" "\\n" </proc/"$pid"/cmdline | grep -Fx "$D/worker.sh" >/dev/null ) &&',
 '  tr "\\000" "\\n" </proc/"$pid"/cmdline | grep -Fx "$tag" >/dev/null',
 '}',
 'match_session(){ [ -f "$D/id" ] && [ "$(cat "$D/id")" = "$1" ] || { echo "Recording changed or absent" >&2; exit 1; }; }'
].join('\n');
var PROBE=[
 'for t in tcpdump ip awk nohup mkfifo tr; do command -v "$t" >/dev/null || { echo "Missing tool: $t" >&2; exit 1; }; done',
 'tcpdump -i any -d "tcp or udp" >/dev/null 2>&1 || { echo "Cannot compile tcpdump filter on any interface" >&2; exit 1; }',
 'awk \'BEGIN {fflush()}\' || exit 1',
 'ip -o addr show >/dev/null || exit 1'
].join('\n');
var STATUS=PRE+'\n'+[
 'if [ ! -d "$D" ]; then echo state=idle; exit 0; fi',
 'echo "id=$(cat "$D/id" 2>/dev/null)"',
 's=$(cat "$D/state" 2>/dev/null || echo interrupted)',
 'if active; then echo active=1; else echo active=0; s=$(cat "$D/state" 2>/dev/null || echo interrupted); case "$s" in running|starting) s=interrupted;; esac; fi',
 'echo "state=$s"',
 'for f in started ended duration; do [ ! -f "$D/$f" ] || printf "%s=%s\\n" "$f" "$(cat "$D/$f")"; done',
 'if [ -f "$D/rows.tsv" ]; then echo "rows=$(wc -l < "$D/rows.tsv")"; else echo rows=0; fi',
 '[ ! -f "$D/stats" ] || printf "stats=%s\\n" "$(cat "$D/stats")"',
 '[ ! -f "$D/addresses" ] || printf "addresses=%s\\n" "$(cat "$D/addresses")"',
 'if [ -f "$D/capture.err" ]; then awk \'/packets dropped by kernel/ {print "kernelDrops=" $1}\' "$D/capture.err" | tail -n 1; fi',
 '[ ! -f "$D/markers" ] || sed "s/^/marker=/" "$D/markers"',
 'exit 0'
].join('\n');
function wrap(script){return 'echo '+Buffer.from("nsenter -t 1 -m -n -- /bin/sh <<'VETRO_NET_MONITOR'\n"+script+"\nVETRO_NET_MONITOR\n").toString('base64')+' | base64 -d | sh';}
function id(v){if(typeof v!=='string'||!/^[a-f0-9]{24}$/.test(v))throw Error('Recording ID required');return v;}
function quote(s){return "'"+String(s).replace(/'/g,"'\\''")+"'";}
function startScript(tag,duration){
 if(DURATIONS.indexOf(duration)<0)throw Error('Invalid recording duration');
 return PRE+'\nset -e\n'+PROBE+'\n'+[
  '[ ! -e "$D" ] || { echo "Export and clear the previous recording first" >&2; exit 1; }',
  'mkdir -p "$B"; chmod 700 "$B"; mkdir "$D"; chmod 700 "$D"',
  'printf "%s\\n" '+id(tag)+' > "$D/id"',
  'printf "%s\\n" '+duration+' > "$D/duration"',
  'date +%s > "$D/started"',
  'echo starting > "$D/state"',
  'ip -o addr show | awk \'$3=="inet" || $3=="inet6" {sub(/\\/.*/,"",$4); if($4!="127.0.0.1" && $4!="::1") printf "%s ",$4} END {print ""}\' > "$D/addresses"',
  '[ -n "$(tr -d " \\n" < "$D/addresses")" ] || { echo "No non-loopback local IP" >&2; exit 1; }',
  'nohup /bin/sh -c '+quote(WORKER)+' vetro-network-monitor-worker "$D" '+tag+' '+duration+' '+quote(AWK)+' </dev/null >"$D/worker.err" 2>&1 &',
  'echo $! > "$D/pid"',
  'sleep 1',
  'active || { echo "Capture did not stay running; inspect worker.err and capture.err" >&2; exit 1; }'
 ].join('\n');
}
function clearScript(tag){return PRE+'\nset -e\nmatch_session '+id(tag)+'\nif active; then echo "Stop recording first" >&2; exit 1; fi\nrm -f "$D/id" "$D/state" "$D/pid" "$D/started" "$D/ended" "$D/duration" "$D/addresses" "$D/rows.tsv" "$D/markers" "$D/stats" "$D/limit" "$D/stop" "$D/capture.err" "$D/worker.err" "$D/aggregate.awk" "$D/worker.sh" "$D/fifo"\nrmdir "$D"';}
function stopScript(tag){return PRE+'\nset -e\nmatch_session '+id(tag)+'\nif active; then : > "$D/stop"; fi';}
function markScript(tag,label){if(MARKS.indexOf(label)<0)throw Error('Invalid marker');return PRE+'\nset -e\nmatch_session '+id(tag)+'\nactive || { echo "Recording inactive" >&2; exit 1; }\nif [ -f "$D/markers" ] && [ "$(wc -l < "$D/markers")" -ge 200 ]; then echo "Marker limit reached" >&2; exit 1; fi\nprintf "%s\\t%s\\n" "$(date +%s)" '+label+' >> "$D/markers"';}
function pageScript(tag,offset,count){
 if(!Number.isInteger(offset)||offset<0||offset>30000||!Number.isInteger(count)||count<1||count>250)throw Error('Invalid page');
 return PRE+'\nset -e\nmatch_session '+id(tag)+'\nif [ -f "$D/rows.tsv" ]; then sed -n "'+(offset+1)+','+(offset+count)+'p" "$D/rows.tsv"; fi';
}
function num(v){var n=Number(v);return v!==undefined&&v!==''&&Number.isFinite(n)&&n>=0?n:null;}
function status(text){
 var d={state:'unknown',active:false,id:null,rows:0,markers:[],addresses:[],scope:'Initial network namespace; TCP/UDP summaries; 5-minute buckets. Byte counts are approximate payload lengths.'};
 String(text).split('\n').forEach(function(line){
  var at=line.indexOf('=');if(at<0)return;var k=line.slice(0,at),v=line.slice(at+1).trim();
  if(k==='state'&&['idle','starting','running','stopped','complete','interrupted','limit'].indexOf(v)>=0)d.state=v;
  else if(k==='id'&&/^[a-f0-9]{24}$/.test(v))d.id=v;
  else if(k==='active')d.active=v==='1';
  else if(['started','ended','duration','rows','kernelDrops'].indexOf(k)>=0)d[k]=num(v);
  else if(k==='stats'){var s=v.split(/\s+/).map(num);if(s.length===4)d.stats={packets:s[0],unparsed:s[1],overflow:s[2],rows:s[3]};}
  else if(k==='addresses')d.addresses=v.split(/\s+/).filter(function(a){return !!net.isIP(a);});
  else if(k==='marker'){var m=v.split('\t');if(m.length===2&&num(m[0])!==null&&MARKS.indexOf(m[1])>=0)d.markers.push({ts:num(m[0]),label:m[1]});}
 });
 if(d.state==='unknown'||d.state!=='idle'&&!d.id||!Number.isInteger(d.rows)||d.rows<0||d.rows>30000)throw Error('Network monitor state unreadable');
 return d;
}
function row(line){
 var a=line.split('\t');if(a.length!==9||['out','in'].indexOf(a[1])<0||['tcp','udp'].indexOf(a[2])<0||!net.isIP(a[3]))return null;
 var values=[a[0],a[4],a[5],a[6],a[7],a[8]].map(num);
 if(values.some(function(n){return n===null||!Number.isInteger(n);})||values[1]>65535)return null;
 return {bucket:values[0],direction:a[1],protocol:a[2],peer:a[3],port:values[1],first:values[2],last:values[3],packets:values[4],payloadBytes:values[5]};
}
function Monitor(execute){this.execute=execute;this.busy=false;}
Monitor.prototype.run=function(s){return this.execute(wrap(s),15000).then(function(r){if(!r||r.exit_code!==0||r.timed_out)throw Error(String(r&&(r.stderr||r.stdout)||'Network monitor command failed').trim().slice(0,300));return String(r.stdout||'');});};
Monitor.prototype.status=function(){return this.run(STATUS).then(status);};
Monitor.prototype.action=function(p){
 var self=this;if(!p||typeof p.action!=='string')return Promise.reject(Error('Expected monitor action'));
 if(this.busy)return Promise.reject(Error('Network monitor change in progress'));
 var script;
 try{
  if(p.action==='probe')return this.run('set -e\n'+PROBE+'\nif command -v conntrack >/dev/null; then echo conntrack=available; else echo conntrack=unavailable; fi').then(function(s){return {ok:true,conntrack:s.trim().split('\n').pop()==='conntrack=available'};});
  if(p.action==='page')return this.run(pageScript(p.id,p.offset,p.count)).then(function(s){var lines=s.trim()?s.trim().split('\n'):[],rows=lines.map(row);if(rows.some(function(r){return !r;}))throw Error('Invalid recording row');return {id:p.id,offset:p.offset,rows:rows};});
  if(p.action==='start'&&p.confirmed===true)script=startScript(crypto.randomBytes(12).toString('hex'),p.duration);
  else if(p.action==='stop')script=stopScript(p.id);
  else if(p.action==='clear'&&p.confirmed===true)script=clearScript(p.id);
  else if(p.action==='mark')script=markScript(p.id,p.label);
  else throw Error('Invalid or unconfirmed monitor action');
 }catch(e){return Promise.reject(e);}
 this.busy=true;return this.run(script).then(function(){return self.status();}).finally(function(){self.busy=false;});
};
return {Monitor:Monitor,AWK:AWK,WORKER:WORKER,startScript:startScript,clearScript:clearScript,pageScript:pageScript,stopScript:stopScript,row:row,status:status};
}());

// Opt-in native DNS list service. No changes to firmware, ConnMan, or system DNS.
// The already verified DNS Guard remains the fallback if this layer is stopped.
module.exports.dnsLists=(function(){
'use strict';
var fs=require('fs'),https=require('https'),crypto=require('crypto'),net=require('net'),dgram=require('dgram'),atomic=require('./atomic-file.js');
var B='/home/owner/share/vetro/dns-lists',PORT=15353,CHAIN='VETRO_DNSL_N4',PARENT='VETRO_DNSG_N4',CLASS='1447362561';
var SOURCES=[
 {id:'amazon',label:'HaGeZi Native Amazon',url:'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/native.amazon-onlydomains.txt'},
 {id:'samsung',label:'HaGeZi Native Samsung',url:'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/native.samsung-onlydomains.txt'}
];
var MAX=1200,MAX_BYTES=40000;
function hash(s){return crypto.createHash('sha256').update(s).digest('hex');}
function rule(s){if(typeof s!=='string')throw Error('Invalid domain rule');s=s.trim().toLowerCase().replace(/^\*\./,'').replace(/\.$/,'');if(s.length>253||s.indexOf('.')<0||!s.split('.').every(function(l){return DOMAIN_LABEL_RE.test(l);})||net.isIP(s)||LOCALHOST_RE.test(s)||/(^|\.)(invalid|local|lan|internal|onion|test)$/.test(s))throw Error('Invalid domain rule: '+s.slice(0,100));return s;}
function rules(a){if(!Array.isArray(a)||a.length>MAX)throw Error('Too many rules (max '+MAX+')');return Array.from(new Set(a.map(rule))).sort();}
function suffix(name,base){return name===base||name.endsWith('.'+base);}
function textRules(s){
 if(typeof s!=='string'||Buffer.byteLength(s)>200000)throw Error('List too large');
 var out=[],expected=null;
 s.split(/\r?\n/).forEach(function(l){l=l.trim();var n=/^# Number of entries:\s*(\d+)\s*$/.exec(l);if(n)expected=Number(n[1]);if(!l||l[0]==='#')return;out.push(rule(l));});
 if(expected!==null&&out.length!==expected)throw Error('Incomplete source list');
 return rules(out);
}
function download(id){var src=SOURCES.find(function(x){return x.id===id;});if(!src)return Promise.reject(Error('Unknown source'));
 return new Promise(function(resolve,reject){
  var done=false,timer,req;
  function finish(e,v){if(done)return;done=true;clearTimeout(timer);if(e){if(req)req.destroy();reject(e);}else resolve(v);}
  req=https.get(src.url,{headers:{'User-Agent':'Vetro DNS lists'},rejectUnauthorized:true},function(r){
   if(r.statusCode!==200){r.resume();return finish(Error('List download HTTP '+r.statusCode));}
   var chunks=[],size=0;r.on('data',function(c){size+=c.length;if(size>200000)return finish(Error('List download too large'));chunks.push(c);});
   r.on('error',finish);r.on('aborted',function(){finish(Error('List download interrupted'));});
   r.on('end',function(){if(done)return;try{var a=textRules(Buffer.concat(chunks).toString('utf8'));if(a.length<10)throw Error('Unexpectedly short source list');finish(null,{id:id,rules:a,updated:new Date().toISOString(),hash:hash(a.join('\n'))});}catch(e){finish(e);}});
  });req.on('error',finish);timer=setTimeout(function(){finish(Error('List download timed out'));},15000);
 });
}
function empty(){return {enabled:false,autoRestore:false,sources:{},selected:[],custom:[],allow:[]};}
function config(p){
 if(!p||typeof p.enabled!=='boolean'||typeof p.autoRestore!=='boolean'||!Array.isArray(p.selected)||!p.sources||typeof p.sources!=='object'||Array.isArray(p.sources))throw Error('Invalid list configuration');
 var c=empty();c.enabled=p.enabled;c.autoRestore=p.autoRestore;
 Object.keys(p.sources).forEach(function(id){
  if(!SOURCES.some(function(s){return s.id===id;}))throw Error('Unknown source');
  var item=p.sources[id],a=rules(item.rules);
  if(!a.length||hash(a.join('\n'))!==item.hash||typeof item.updated!=='string'||!Number.isFinite(Date.parse(item.updated)))throw Error('Invalid source snapshot');
  c.sources[id]={rules:a,hash:item.hash,updated:item.updated};
 });
 c.selected=Array.from(new Set(p.selected));if(c.selected.some(function(id){return !c.sources[id];}))throw Error('Download selected lists first');
 c.selected.sort();c.custom=rules(p.custom);c.allow=rules(p.allow);
 if(Buffer.byteLength(JSON.stringify(c))>MAX_BYTES)throw Error('Combined snapshots exceed 40 KB');
 var compiled=compile(c);if(c.enabled&&!compiled.block.length)throw Error('No effective block rules');
 return c;
}
function compile(c){
 var raw=rules(c.custom.concat(c.selected.reduce(function(a,id){return a.concat(c.sources[id].rules);},[])));
 var essential=blocklist.ESSENTIAL.map(function(e){return e.host;});
 // Never permit even a parent suffix to encompass a protected system domain.
 var protectedRules=raw.filter(function(b){return essential.some(function(e){return suffix(e,b);});});
 var block=raw.filter(function(b){return protectedRules.indexOf(b)<0&&!c.allow.some(function(a){return suffix(b,a);});});
 // A more specific exception overrides a parent dnsmasq local zone.
 var allow=c.allow.filter(function(a){return block.some(function(b){return suffix(a,b);});});
 return {block:block,allow:allow,protected:protectedRules};
}
function runtime(c,resolver){
 resolver=module.exports.dnsGuard.validate(resolver);var d=compile(c);
 var lines=['port='+PORT,'listen-address=127.0.0.1','bind-interfaces','no-resolv','no-hosts','cache-size=0','user=nobody','group=nobody','pid-file='+B+'/dnsmasq.pid','server='+resolver,
 'host-record=vetro-list-health.invalid,127.0.0.42','local=/vetro-list-block.invalid/'];
 d.block.forEach(function(a){lines.push('local=/'+a+'/');});
 d.allow.forEach(function(a){lines.push('server=/'+a+'/'+resolver);});
 var s=lines.join('\n')+'\n';if(Buffer.byteLength(s)>30000)throw Error('Runtime configuration too large (30 KB)');return s;
}
function wrap(s){var w='echo '+Buffer.from("nsenter -t 1 -m -n -- /bin/sh <<'VETRO_DNS_LISTS'\n"+s+"\nVETRO_DNS_LISTS\n").toString('base64')+' | base64 -d | sh';if(Buffer.byteLength(w)>64000)throw Error('Root command too large');return w;}
var PRE=[
 'B='+B,'N='+CHAIN,'G='+PARENT,'CG=/sys/fs/cgroup/net_cls/vetro-dns-lists','CLASS='+CLASS,'umask 077',
 'fw(){ iptables -w 2 -t nat "$@"; }',
 'hook(){ fw -C "$G" -j "$N" >/dev/null 2>&1; }',
 'chain(){ fw -S "$N" >/dev/null 2>&1; }',
 'owned(){ [ -f "$B/owned" ] && [ ! -L "$B/owned" ]; }',
 'identity(){ p=$1; case "$p" in ""|*[!0-9]*) return 1;; esac; [ "$p" -gt 1 ] && kill -0 "$p" 2>/dev/null && [ "$(readlink /proc/"$p"/exe)" = "/usr/bin/dnsmasq" ] && tr "\\000" "\\n" </proc/"$p"/cmdline | awk -v file="$B/runtime.conf" \'(last=="-C" && $0==file) || $0=="--conf-file="file {found=1} {last=$0} END {exit !found}\'; }',
 'alive(){ for f in "$B/dnsmasq.pid" "$B/pid"; do if [ -f "$f" ] && [ ! -L "$f" ] && identity "$(cat "$f")"; then return 0; fi; done; return 1; }',
 'nobody(){ alive && [ "$(awk \'/^Uid:/{print $3}\' /proc/"$p"/status)" = 99 ]; }',
 'cgowned(){ [ -f "$B/cg-owned" ] && [ ! -L "$B/cg-owned" ]; }',
 'classified(){ nobody && cgowned && [ "$(cat "$CG/net_cls.classid" 2>/dev/null)" = "$CLASS" ] && awk -F: \'$2=="net_cls" && $3=="/vetro-dns-lists" {ok=1} END{exit !ok}\' /proc/"$p"/cgroup; }',
 'cgclean(){ if cgowned; then if [ -d "$CG" ]; then rmdir "$CG" || { echo "Owned DNS process group not empty" >&2; return 1; }; fi; rm -f "$B/cg-owned"; fi; }',
 'watchok(){ [ "$(cat "$B/watch.ready" 2>/dev/null)" = "$(cat "$B/generation" 2>/dev/null)" ] && [ -s "$B/generation" ] && wpid=$(cat "$B/watch.pid" 2>/dev/null) && case "$wpid" in ""|*[!0-9]*) return 1;; *) [ "$wpid" -gt 1 ] && kill -0 "$wpid" 2>/dev/null;; esac; }',
 'unhook(){ while hook; do fw -D "$G" -j "$N" || return 1; done; }',
 'backup(){ s=$(mktemp -d "$B/backup.XXXXXX") && iptables-save -t nat > "$s/nat.save" && { [ ! -f "$B/runtime.conf" ] || cp "$B/runtime.conf" "$s/runtime.conf"; }; }',
 'clean(){ if chain || hook; then owned || { echo "DNS list chain collision" >&2; return 1; }; fi; if owned; then rm -f "$B/generation"; unhook || return 1; if chain; then fw -F "$N" && fw -X "$N" || return 1; fi; if alive; then kill "$p" || return 1; i=0; while alive && [ "$i" -lt 3 ]; do sleep 1; i=$((i+1)); done; if alive; then echo "Owned dnsmasq did not stop" >&2; return 1; fi; fi; cgclean || return 1; rm -f "$B/pid" "$B/dnsmasq.pid" "$B/generation" "$B/digest" "$B/owned" "$B/watch.ready" "$B/watch.pid" "$B/watch.in"; fi; }',
 'secure(){ [ ! -L "$B" ] || return 1; mkdir -p "$B" && [ "$(stat -c %u "$B")" = 0 ] && chmod 700 "$B"; }',
 'guard(){ fw -S "$G" >/dev/null 2>&1 && fw -C OUTPUT -j "$G" >/dev/null 2>&1; }'
].join('\n')+'\n';
function rootRules(resolver){resolver=module.exports.dnsGuard.validate(resolver);var list=[];['udp','tcp'].forEach(function(p){var d='-p '+p+' --dport 53';list.push(d+' -d 127.0.0.0/8 -j RETURN',d+' -d '+resolver+' -m cgroup --cgroup '+CLASS+' -j RETURN',d+' -j REDIRECT --to-ports '+PORT);});return list;}
function prepared(s,tag){
 if(!/^[a-f0-9]{32}$/.test(tag))throw Error('Invalid generation');
 // Transfer and validate the configuration separately from the short daemon launch.
 return PRE+'set -e\nsecure || exit 1\nbackup || exit 1\nclean || exit 1\n'+
 'guard || { echo "DNS Guard not present" >&2; exit 1; }\n'+
 '[ "$(id -u nobody)" = 99 ] || { echo "Expected nobody UID 99" >&2; exit 1; }\n'+
 'echo '+Buffer.from(s).toString('base64')+' | base64 -d > "$B/runtime.new"\n'+
 '[ "$(sha256sum < "$B/runtime.new" | awk \'{print $1}\')" = '+hash(s)+' ] || exit 1\n'+
 '/usr/bin/dnsmasq --test -C "$B/runtime.new"\n'+
 'mv "$B/runtime.new" "$B/runtime.conf"\nprintf "%s\\n" '+tag+' > "$B/generation"\nprintf "%s\\n" '+hash(s)+' > "$B/digest"\ntouch "$B/owned"\n';
}
function startDaemon(tag,digest){
 if(!/^[a-f0-9]{32}$/.test(tag)||!/^[a-f0-9]{64}$/.test(digest))throw Error('Invalid prepared configuration identity');
 return PRE+'set -e\nsecure && owned && guard || { echo "Prepared DNS service or Guard unavailable" >&2; exit 1; }\n'+
 '[ "$(cat "$B/generation")" = '+tag+' ] && [ "$(cat "$B/digest")" = '+digest+' ] && [ "$(sha256sum < "$B/runtime.conf" | awk \'{print $1}\')" = '+digest+' ] || { echo "Prepared DNS configuration changed" >&2; exit 1; }\n'+
 'if alive || hook || chain; then echo "Unexpected existing native DNS service or rules" >&2; exit 1; fi\n'+
 'rm -f "$B/pid" "$B/dnsmasq.pid"\n'+
 'if [ -e "$CG" ] || cgowned; then echo "DNS process group collision" >&2; exit 1; fi\n'+
 'classes=$(find /sys/fs/cgroup/net_cls -name net_cls.classid -exec cat {} \\;) || exit 1\n'+
 'if printf "%s\\n" "$classes" | grep -Fx "$CLASS" >/dev/null; then echo "DNS class ID already in use" >&2; exit 1; fi\n'+
 'oldgroup=$(awk -F: \'$2=="net_cls" {print $3}\' /proc/$$/cgroup)\ncase "$oldgroup" in /*) ;; *) echo "No current net_cls group" >&2; exit 1;; esac\noldcg=/sys/fs/cgroup/net_cls$oldgroup\n[ -f "$oldcg/cgroup.procs" ] || exit 1\n'+
 'mkdir "$CG" && touch "$B/cg-owned" || exit 1\n'+
 'printf "%s\\n" "$CLASS" > "$CG/net_cls.classid"\n'+
 'trap \'echo $$ > "$oldcg/cgroup.procs"\' EXIT\necho $$ > "$CG/cgroup.procs"\n'+
 '/usr/bin/dnsmasq -C "$B/runtime.conf" -8 "$B/daemon.log" || { echo "Native dnsmasq daemon start failed" >&2; tail -c 1000 "$B/daemon.log" >&2; exit 1; }\n'+
 'echo $$ > "$oldcg/cgroup.procs"\ntrap - EXIT\ni=0; while ! classified && [ "$i" -lt 3 ]; do sleep 1; i=$((i+1)); done\n'+
 'classified || { echo "dnsmasq PID, UID or net_cls membership verification failed" >&2; tail -c 1000 "$B/daemon.log" >&2; clean; exit 1; }\n'+
 'printf "%s\\n" "$p" > "$B/pid"\n';
}
function watchWorker(tag){
 if(!/^[a-f0-9]{32}$/.test(tag))throw Error('Invalid generation');
 return PRE+'set -e\nclassified && guard && [ "$(cat "$B/generation" 2>/dev/null)" = '+tag+' ] || exit 1\nprintf "%s\\n" "$$" > "$B/watch.pid"\nprintf "%s\\n" '+tag+' > "$B/watch.ready"\nwhile [ "$(cat "$B/generation" 2>/dev/null)" = '+tag+' ]; do\n sleep 5\n [ "$(cat "$B/generation" 2>/dev/null)" = '+tag+' ] || exit 0\n if ! classified || ! guard; then unhook; exit 0; fi\ndone';
}
function watchPrepare(tag){
 var worker=watchWorker(tag);
 return PRE+'set -e\nowned && classified && guard && [ "$(cat "$B/generation")" = '+tag+' ] || exit 1\n'+
 'if chain || hook; then echo "Unexpected existing list rules" >&2; exit 1; fi\n'+
 'rm -f "$B/watch.ready" "$B/watch.pid"\n'+
 'echo '+Buffer.from(worker).toString('base64')+' | base64 -d > "$B/watch.in"\n'+
 '[ "$(sha256sum < "$B/watch.in" | awk \'{print $1}\')" = '+hash(worker)+' ] || exit 1\n';
}
function watchStart(tag){
 var worker=watchWorker(tag);
 return PRE+'set -e\nowned && classified && guard && [ "$(cat "$B/generation")" = '+tag+' ] || exit 1\n'+
 '[ "$(sha256sum < "$B/watch.in" | awk \'{print $1}\')" = '+hash(worker)+' ] || { echo "DNS watchdog script changed" >&2; exit 1; }\n'+
 'command -v systemd-run >/dev/null || { echo "systemd-run unavailable" >&2; exit 1; }\n'+
 'systemd-run --unit=vetro-dns-watch-'+tag+' /bin/sh -c \'exec /bin/sh < "$1" > "$2" 2>&1\' vetro-dns-list-watch "$B/watch.in" "$B/watch.log"\n'+
 'i=0; while ! watchok && [ "$i" -lt 3 ]; do sleep 1; i=$((i+1)); done\nwatchok && classified && guard || { echo "DNS watchdog did not become ready" >&2; tail -c 1000 "$B/watch.log" >&2; exit 1; }\n';
}
function activation(resolver,tag){
 if(!/^[a-f0-9]{32}$/.test(tag))throw Error('Invalid generation');
 resolver=module.exports.dnsGuard.validate(resolver);
 var rs=rootRules(resolver);
 // Install all rules before attaching the jump. On any failure detach first.

 return PRE+'set -e\nowned && watchok && classified && guard && [ "$(cat "$B/generation")" = '+tag+' ] || exit 1\n'+
 'if chain || hook; then echo "Unexpected existing list rules" >&2; exit 1; fi\n'+
 'rollback(){ rc=$?; trap - EXIT; if [ "$rc" -ne 0 ]; then unhook; if chain; then fw -F "$N"; fw -X "$N"; fi; fi; exit "$rc"; }\ntrap rollback EXIT\n'+
 'fw -N "$N"\n'+rs.map(function(r){return 'fw -A "$N" '+r;}).join('\n')+'\n'+
 'watchok && classified && guard || { echo "DNS watchdog unavailable before redirect" >&2; exit 1; }\n'+
 'fw -I "$G" 1 -j "$N"\n'+rs.map(function(r){return 'fw -C "$N" '+r;}).join('\n')+'\nhook\ntrap - EXIT\n';
}
function stopScript(emergency){return PRE+'set -e\nif [ -d "$B" ]; then secure || exit 1; '+(emergency?'':'backup || exit 1; ')+'fi\nclean\nif hook || chain; then exit 1; fi\n';}
function statusScript(resolver){
 var rs=resolver?rootRules(resolver):[];
 return PRE+'echo running=$(if classified; then echo 1; else echo 0; fi)\necho hook=$(if hook; then echo 1; else echo 0; fi)\necho chain=$(if chain; then echo 1; else echo 0; fi)\necho owned=$(if owned; then echo 1; else echo 0; fi)\necho digest=$(cat "$B/digest" 2>/dev/null)\n'+
 (rs.length?'if watchok && [ "$(fw -S "$G" | awk \'/^-A / {print;exit}\')" = "-A '+PARENT+' -j '+CHAIN+'" ] && [ "$(fw -S "$N" | grep -c \'^-A \')" = '+rs.length+' ] && '+rs.map(function(r){return 'fw -C "$N" '+r+' >/dev/null 2>&1';}).join(' && ')+'; then echo verified=1; else echo verified=0; fi\n':'echo verified=0\n');
}
function packet(name,id){var head=Buffer.alloc(12);head.writeUInt16BE(id,0);head.writeUInt16BE(0x100,2);head.writeUInt16BE(1,4);return Buffer.concat([head].concat(name.split('.').map(function(x){return Buffer.concat([Buffer.from([x.length]),Buffer.from(x)]);}),[Buffer.from([0,0,1,0,1])]));}
function answer(b,id,kind){
 if(b.length<12||b.readUInt16BE(0)!==id||!(b[2]&0x80)||b[2]&2)return false;
 var code=b[3]&15,count=b.readUInt16BE(6);
 if(kind==='block')return code===3&&count===0;
 if(kind==='upstream')return code===0&&count>0;
 return code===0&&count===1&&b.slice(-4).equals(Buffer.from([127,0,0,42]));
}
function query(host,port,name,kind,tcp){
 return new Promise(function(resolve,reject){
  var id=crypto.randomBytes(2).readUInt16BE(0),msg=packet(name,id),sock,buf=Buffer.alloc(0),done=false,timer;
  function finish(e){if(done)return;done=true;clearTimeout(timer);try{tcp?sock.destroy():sock.close();}catch(x){}if(e)reject(e);else resolve();}
  function result(b){finish(answer(b,id,kind)?null:Error('DNS probe response not verified: '+kind+(tcp?' TCP':' UDP')));}
  timer=setTimeout(function(){finish(Error('DNS probe timed out: '+kind));},3500);
  if(tcp){sock=net.createConnection({host:host,port:port},function(){var l=Buffer.alloc(2);l.writeUInt16BE(msg.length);sock.write(Buffer.concat([l,msg]));});sock.on('data',function(b){buf=Buffer.concat([buf,b]);if(buf.length>65537)return finish(Error('Oversized DNS reply'));if(buf.length>=2&&buf.length>=buf.readUInt16BE(0)+2)result(buf.slice(2,buf.readUInt16BE(0)+2));});sock.on('end',function(){finish(Error('DNS connection closed'));});}
  else {sock=dgram.createSocket('udp4');sock.on('message',function(b,r){if(r.address===host&&r.port===port)result(b);});sock.send(msg,port,host,function(e){if(e)finish(e);});}
  sock.on('error',finish);
 });
}
function probe(host,port,upstream){var checks=[['vetro-list-health.invalid','health'],['vetro-list-block.invalid','block']];if(upstream)checks.push(['example.com','upstream']);return Promise.all(checks.reduce(function(a,q){return a.concat([query(host,port,q[0],q[1],false),query(host,port,q[0],q[1],true)]);},[]));}
function Lists(opts){this.file=opts.file;this.execute=opts.execute;this.guard=opts.guard;this.probe=opts.probe||probe;this.download=opts.download||download;this.busy=false;this.note=null;}
Lists.prototype.read=function(file){try{return config(JSON.parse(fs.readFileSync(file||this.file,'utf8')));}catch(e){if(e.code==='ENOENT')return null;throw Error('DNS list settings unreadable; disable remains available');}};
Lists.prototype.run=function(s){return this.execute(wrap(s),16000).then(function(r){if(!r||r.exit_code!==0||r.timed_out)throw Error((r?(r.timed_out?'Root command timed out; ':'')+'exit '+r.exit_code+': '+[r.stdout,r.stderr].filter(Boolean).join(' | ').trim().slice(-600):'DNS list root operation failed'));return String(r.stdout||'');});};
Lists.prototype.state=function(c){
 var self=this;return this.guard.status().then(function(g){return self.run(statusScript(g.resolver)).then(function(raw){var pairs={};raw.split('\n').forEach(function(l){var i=l.indexOf('=');if(i>=0)pairs[l.slice(0,i)]=l.slice(i+1);});
  var prepared=!!(pairs.running==='1'&&pairs.owned==='1'),active=!!(c.enabled&&prepared&&pairs.hook==='1'&&pairs.verified==='1'&&pairs.digest===hash(runtime(c,g.resolver))&&g.applied);
  return {config:c,revision:hash(JSON.stringify(c)),backupAvailable:fs.existsSync(self.file+'.previous'),catalog:SOURCES,summary:compile(c),runtime:{prepared:prepared,hook:pairs.hook==='1',chain:pairs.chain==='1',active:active,guard:g.applied,upstream:g.resolver},note:self.note};
 });});
};
Lists.prototype.status=function(){var c=this.read()||empty();return this.state(c);};
Lists.prototype.save=function(next,prior){atomic.write(fs,this.file+'.previous',JSON.stringify(prior),{mode:384});atomic.write(fs,this.file,JSON.stringify(next),{mode:384});};
Lists.prototype.apply=function(c,mode){
 var self=this;return this.guard.status().then(function(g){
  if(!g.applied)throw Error('Enable and verify DNS Guard first');
  var s=runtime(c,g.resolver),tag=crypto.randomBytes(16).toString('hex'),prepare=prepared(s,tag),start=startDaemon(tag,hash(s));wrap(prepare);wrap(start);
  return Promise.resolve().then(function(){return self.run(prepare);}).catch(function(e){throw Error('Configuration preparation: '+e.message);}).then(function(){
   return self.run(start).catch(function(e){throw Error('Daemon startup: '+e.message);});
  }).then(function(){return self.probe('127.0.0.1',PORT,true);}).then(function(){
   if(mode==='test')return self.run(stopScript()).then(function(){self.note='Isolated UDP/TCP block and forwarding tests passed; no DNS redirect installed';});
   return self.guard.status().then(function(now){
    if(!now.applied||now.resolver!==g.resolver)throw Error('DNS Guard changed');
    return self.run(watchPrepare(tag)).catch(function(e){throw Error('Watchdog preparation: '+e.message);}).then(function(){return self.run(watchStart(tag)).catch(function(e){throw Error('Watchdog start: '+e.message);});}).then(function(){return self.run(activation(g.resolver,tag)).catch(function(e){throw Error('Firewall activation: '+e.message);});});
   }).then(function(){return self.probe(g.resolver,53,true);}).then(function(){return self.guard.status();}).then(function(verified){
    if(!verified.applied||verified.resolver!==g.resolver)throw Error('Base DNS Guard verification failed after activation');
    self.note='Local DNS filter verified over UDP and TCP';
   });
  }).catch(function(e){return self.run(stopScript(true)).then(function(){throw Error(e.message+'; DNS Guard fallback restored');},function(x){throw Error(e.message+'; automatic cleanup not confirmed: '+x.message);});});
 });
};
Lists.prototype.action=function(p){
 var self=this;return Promise.resolve().then(function(){
  if(!p||typeof p.action!=='string')throw Error('Invalid list action');
  if(p.action==='download')return self.download(p.id);
  if(p.action==='match'){
   var compiled=compile(config(p.config)),observed=rules(p.domains);
   return {matches:observed.map(function(name){var blocked=compiled.block.filter(function(b){return suffix(name,b);});var exception=compiled.allow.find(function(a){return suffix(name,a);});return {name:name,blocked:blocked.length>0&&!exception,rule:blocked.sort(function(a,b){return b.length-a.length;})[0]||null,exception:exception||null};})};
  }
  if(self.busy)throw Error('DNS list change already in progress');self.busy=true;
  return Promise.resolve().then(function(){
   if(p.action==='disable'&&p.confirmed===true){
    var current;try{current=self.read()||empty();}catch(e){return self.run(stopScript(true)).then(function(){self.note='Native filter stopped; saved settings unreadable';return {stopped:true,note:self.note};});}
    if(current.enabled)atomic.write(fs,self.file+'.previous',JSON.stringify(current),{mode:384});
    return self.run(stopScript()).catch(function(){return self.run(stopScript(true));}).then(function(){
     if(current.enabled)atomic.write(fs,self.file,JSON.stringify(Object.assign({},current,{enabled:false})),{mode:384});
     self.note='Native DNS filter stopped; DNS Guard unchanged';return self.status();
    });
   }
   var prior=self.read()||empty();if(p.revision!==hash(JSON.stringify(prior)))throw Error('DNS list configuration changed; reload');
   if(p.confirmed!==true)throw Error('Explicit confirmation required');
   var next=p.action==='undo'?self.read(self.file+'.previous'):config(p.config);
   if(!next||['undo','save','test'].indexOf(p.action)<0)throw Error('Unknown list action or no backup');
   if(p.action==='test')return self.state(prior).then(function(state){if(state.runtime.hook||state.runtime.chain)throw Error('Disable native filter before isolated test');if(!compile(next).block.length)throw Error('Select at least one rule for testing');return self.apply(next,'test');}).then(function(){return self.status();});
   var changed=hash(JSON.stringify(next))!==hash(JSON.stringify(prior));
   function commit(){
    if(changed)atomic.write(fs,self.file+'.previous',JSON.stringify(prior),{mode:384});
    return (next.enabled?self.apply(next,'enable'):self.run(stopScript())).then(function(){
     try{atomic.write(fs,self.file,JSON.stringify(next),{mode:384});}catch(e){if(next.enabled)return self.run(stopScript()).then(function(){throw e;});throw e;}return self.status();
    });
   }
   if(!changed)return self.state(prior).then(function(existing){if(next.enabled?existing.runtime.active:!existing.runtime.hook&&!existing.runtime.chain&&!existing.runtime.prepared)return existing;return commit();});
   return commit();
  }).finally(function(){self.busy=false;});
 });
};
Lists.prototype.restore=function(){
 var self=this;return Promise.resolve().then(function(){
  if(self.busy)return;var c=self.read();if(!c||!c.enabled||!c.autoRestore)return;
  self.busy=true;return self.state(c).then(function(s){if(!s.runtime.active){if(!s.runtime.guard)throw Error('DNS Guard not ready');return self.apply(c,'enable');}}).finally(function(){self.busy=false;});
 });
};
return {Lists:Lists,config:config,compile:compile,rule:rule,textRules:textRules,runtime:runtime,prepared:prepared,startDaemon:startDaemon,watchPrepare:watchPrepare,watchStart:watchStart,activation:activation,stopScript:stopScript,statusScript:statusScript,rootRules:rootRules,packet:packet,answer:answer,empty:empty,hash:hash,SOURCES:SOURCES};
}());
