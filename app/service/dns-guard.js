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
            '  [ "$('+t.cmd+' -S '+t.chain+' | grep -c \'^-A \')" = '+t.rules.length+' ] &&\n'+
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
module.exports={Guard:Guard,validate:validate,statusScript:statusScript,applyScript:applyScript,disableScript:disableScript};
