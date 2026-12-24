'use strict';
// Opt-in LS03D preview: recover Kodi's CEC stream path on confirmed entry to HDMI 1.
// No power, volume, receiver, ARC/eARC, HDMI input switching or discovery commands.
var fs=require('fs'),atomic=require('./atomic-file.js');
var WAIT_MS=15000, RETRY_MS=500, MAX_ATTEMPTS=32;
var FRONT='memory/appfw/current_fullscreen_appid',SOURCE='memory/system/source_type',TEXT='memory/tvs/sourcetype',POWER='memory/pm/state';
var ART='org.tizen.art-app',VIEWER='org.tizen.tv-viewer';
var READ='B=/usr/bin/buxton2ctl; [ -x "$B" ] || exit 127; '+[FRONT,SOURCE,TEXT,POWER].map(function(k){return '"$B" get memory '+k+' || exit 1';}).join('; ');
function state(text){
    var values={};
    String(text||'').split('\n').forEach(function(line){
        var m=/^\[memory\] (\S+) = (?:String|Int32): (.*)$/.exec(line.trim());if(m)values[m[1]]=m[2];
    });
    if(!values[FRONT]||values[POWER]===undefined||values[SOURCE]===undefined||values[TEXT]===undefined)return 'unknown';
    if(values[POWER]!=='1')return 'screen-not-on'; // conservative: no writes on dim/sleep/unknown power states
    if(values[FRONT]===ART&&values[SOURCE]==='-1'&&values[TEXT]==='SOURCE_TYPE_HDMI1')return 'art';
    if(values[FRONT]===VIEWER&&values[SOURCE]==='13'&&values[TEXT]==='SOURCE_TYPE_HDMI1')return 'hdmi1';
    return 'other';
}
function Gate(){this.previous='unknown';}
// A missing/failed observation is not a transition. A confirmed HDMI1 entry
// (including the first observation after enabling) gets at most one repair window.
Gate.prototype.sample=function(s){if(s==='unknown')return false;var yes=this.previous!=='hdmi1'&&s==='hdmi1';this.previous=s;return yes;};
// All preconditions are checked again inside the same root shell immediately before
// the single write. Never guess receiver/device indexes or route a different port.
var PRECHECK=[
 'B=/usr/bin/buxton2ctl',
 'get(){ "$B" get memory "$1" 2>/dev/null; }',
 'is_hdmi1(){ [ "$(get '+FRONT+')" = "[memory] '+FRONT+' = String: '+VIEWER+'" ] && [ "$(get '+SOURCE+')" = "[memory] '+SOURCE+' = Int32: 13" ] && [ "$(get '+TEXT+')" = "[memory] '+TEXT+' = String: SOURCE_TYPE_HDMI1" ] && [ "$(get '+POWER+')" = "[memory] '+POWER+' = Int32: 1" ]; }',
 'cec(){ busctl --timeout=2 --no-pager call org.tizen.tv.hdmicec /org/tizen/tv/hdmicec org.tizen.tv.HdmiCec "$@"; }',
 'skip(){ echo "SKIP|$1"; exit 0; }',
 'wait_for(){ echo "WAIT|$1"; exit 0; }',
 'is_hdmi1 || skip state-changed',
 '[ "$(cec IsEnable)" = "i 1" ] || skip cec-disabled-or-unavailable',
 '[ "$(cec HasActiveSource)" = "i 0" ] || skip active-source-present-or-unknown',
].join('\n');
var ENUMERATE=[
 'count=$(cec GetDeviceCount b true) || skip devices-unavailable',
 'set -- $count; [ "$1" = ii ] && [ "$2" = 0 ] || skip devices-unavailable',
 'case "$3" in 0) wait_for no-cec-devices;; 1|2|3|4|5|6|7|8|9|10|11|12|13|14|15|16) n=$3;; *) skip invalid-device-count;; esac',
 'i=0; found=0; named=0; while [ "$i" -lt "$n" ]; do name=$(cec GetDeviceName i "$i") || wait_for device-unavailable; port=$(cec GetDevicePortNum i "$i") || wait_for device-unavailable; if [ "$name" = \'is 0 "Kodi"\' ]; then named=$((named+1)); if [ "$port" = "ii 0 1" ]; then found=$((found+1)); fi; fi; i=$((i+1)); done',
 '[ "$named" != 0 ] || wait_for Kodi-not-listed',
 'if [ "$found" = 0 ]; then wait_for Kodi-port-not-ready; fi',
 'if [ "$found" != 1 ] || [ "$named" != 1 ]; then skip Kodi-not-uniquely-on-HDMI1; fi',
].join('\n');
var WRITE=[
 'is_hdmi1 || skip state-changed',
 '[ "$(cec HasActiveSource)" = "i 0" ] || skip active-source-present-or-unknown',
 '# The only mutation, user tested on the target TV:',
 'result=$(cec SetDeviceStreamPathByHdmiPort i 1) || exit 1',
 'echo "SENT|$result"',
 'sleep 1'
].join('\n');
var REPORT=[
 'echo "ACTIVE|$(cec GetActiveDeviceName)"',
 'echo "HAS|$(cec HasActiveSource)"',
 'echo "ARC|$(cec IsReceiverConnectedInARCPort)"'
].join('\n');
var REPAIR=[PRECHECK,ENUMERATE,WRITE,REPORT].join('\n');
// Fast mode deliberately assumes fixed HDMI1 wiring, not a fully enumerated device list.
var FAST_REPAIR=[PRECHECK,WRITE,REPORT].join('\n');
var VERIFY=PRECHECK.split('\n').filter(function(line){return line.indexOf('HasActiveSource')<0;}).concat(REPORT).join('\n');
function verified(t){return /^HAS\|i 1$/m.test(t)&&/^ACTIVE\|is 0 "Kodi"$/m.test(t);}
function arcInfo(t){return /^ARC\|i 0$/m.test(t)?' · ARC not connected (informational)':!/^ARC\|i 1$/m.test(t)?' · ARC status unavailable (informational)':'';}
function expiredNote(p){return p.verify?'Fast command sent; Kodi source not verified before timeout':'Skipped: CEC devices not ready before timeout';}
function checked(r){if(!r||r.exit_code!==0||r.timed_out)throw Error('CEC root command failed or timed out');return String(r.stdout||'');}
function Repair(opts){
    opts=opts||{};this.file=opts.file||'/opt/usr/home/owner/share/vetro-cec-repair-v078.json';this.execute=opts.execute;this.ready=opts.ready||function(){return true;};this.connected=opts.connected||function(){return true;};
    this.now=opts.now||function(){var t=process.hrtime();return t[0]*1000+t[1]/1e6;};this.pending=null;this.enabled=false;this.fast=false;this.running=false;this.busy=false;this.gen=0;this.gate=new Gate();this.current='unknown';this.last=null;this.note='Disabled';
    try{var p=JSON.parse(fs.readFileSync(this.file,'utf8'));this.enabled=p.enabled===true;this.fast=p.fast===true;}catch(e){if(e.code!=='ENOENT')this.note='Saved configuration unreadable; disabled';}
}
Repair.prototype.status=function(){return {enabled:this.enabled,fast:this.fast,current:this.current,note:this.note,last:this.last,busy:this.busy,port:1,expectedDevice:'Kodi'};};
Repair.prototype.start=function(){this.running=true;this.schedule(0);};
Repair.prototype.stop=function(){this.running=false;this.gen++;clearTimeout(this.timer);this.timer=null;this.gate=new Gate();this.pending=null;this.current='unknown';};
Repair.prototype.save=function(enabled,fast){if(typeof enabled!=='boolean'||(fast!==undefined&&typeof fast!=='boolean'))throw Error('Expected enabled and optional fast booleans');fast=fast===undefined?this.fast:fast;atomic.write(fs,this.file,JSON.stringify({enabled:enabled,fast:fast}),{mode:384});this.stop();this.enabled=enabled;this.fast=fast;this.note=enabled?'Waiting for HDMI 1 entry':'Disabled';this.start();return this.status();};
Repair.prototype.schedule=function(ms){var self=this;clearTimeout(this.timer);if(!this.running||!this.enabled)return;this.timer=setTimeout(function(){self.timer=null;self.tick();},ms);if(this.timer.unref)this.timer.unref();};
Repair.prototype.tick=function(){
    var self=this;if(!this.running||!this.enabled)return Promise.resolve();
    if(this.busy)return Promise.resolve();
    if(this.pending&&this.now()>=this.pending.deadline){this.note=expiredNote(this.pending);this.pending=null;}
    if(!this.connected()){this.pending=null;this.note='Root agent disconnected';this.schedule(1000);return Promise.resolve();}
    if(!this.ready()){this.schedule(this.pending?RETRY_MS:1000);return Promise.resolve();}
    var gen=this.gen;function live(){return self.running&&self.enabled&&self.gen===gen;}
    this.busy=true;
    return Promise.resolve().then(function(){return self.execute(READ,3000,live);}).then(function(r){
        if(!live())return;self.current=state(checked(r));var recover=self.gate.sample(self.current);
        if(self.current!=='hdmi1'){self.pending=null;self.note=self.current==='art'?'Art Mode observed; waiting for HDMI 1':self.current==='unknown'?'Native state unavailable; no repair':'Waiting for HDMI 1 entry';return;}
        if(recover)self.pending={deadline:self.now()+WAIT_MS,attempts:0};
        if(!self.pending){if(self.note==='Root agent disconnected'||self.note==='Native state unavailable; no repair')self.note='HDMI 1 unchanged; no automatic retry';return;}
        if(self.now()>=self.pending.deadline||self.pending.attempts>=MAX_ATTEMPTS){self.note=expiredNote(self.pending);self.pending=null;return;}
        var attempt=self.pending;attempt.attempts++;
        function attemptLive(){return live()&&self.pending===attempt&&self.now()<attempt.deadline;}
        self.note=attempt.verify?'Fast command sent; checking Kodi source':'Checking HDMI 1 CEC source (attempt '+attempt.attempts+')';
        var command=attempt.verify?VERIFY:self.fast?FAST_REPAIR:REPAIR;
        return self.execute(command,20000,attemptLive).then(function(x){
            if(!live())return;
            var t=checked(x),skip=/^SKIP\|(.+)$/m.exec(t),wait=/^WAIT\|(.+)$/m.exec(t);
            if(attempt.verify){
                if(skip){self.pending=null;self.note='Fast command sent; verification stopped: '+skip[1];return;}
                if(verified(t)){self.pending=null;self.note='Kodi CEC source verified'+arcInfo(t);return;}
                if(self.now()>=attempt.deadline||attempt.attempts>=MAX_ATTEMPTS){self.pending=null;self.note=expiredNote(attempt);return;}
                self.note='Fast command sent; waiting for Kodi source'+arcInfo(t);return;
            }
            if(wait&&!self.fast&&!/^SENT\|/m.test(t)){
                if(self.now()<attempt.deadline&&attempt.attempts<MAX_ATTEMPTS){self.note='Waiting for CEC: '+wait[1];return;}
                self.pending=null;self.note='Skipped: CEC not ready before timeout ('+wait[1]+')';return;
            }
            self.pending=null; // Never retry after a write, an ambiguous response, or a terminal skip.
            if(skip){self.note='Skipped: '+skip[1];return;}
            if(!/^SENT\|i -?\d+$/m.test(t)){self.note='CEC command response unknown; check CEC and ARC';return;}
            self.last=new Date().toISOString();
            self.note=(verified(t)?'Kodi CEC source verified':'CEC command returned; source not yet verified')+arcInfo(t);
            if(self.fast&&!verified(t)){self.pending={deadline:self.now()+WAIT_MS,attempts:0,verify:true};self.note='Fast command sent; waiting for Kodi source'+arcInfo(t);}

        });
    }).catch(function(e){if(live()){self.note=e.message;self.pending=null;}}).finally(function(){self.busy=false;if(live())self.schedule(self.pending?RETRY_MS:self.current==='art'?750:2500);else if(self.running&&self.enabled)self.schedule(1000);});
};
module.exports={Repair:Repair,Gate:Gate,state:state,READ:READ,REPAIR:REPAIR,FAST_REPAIR:FAST_REPAIR,VERIFY:VERIFY};
