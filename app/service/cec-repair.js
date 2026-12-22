'use strict';
// Opt-in LS03D preview: recover Kodi's CEC stream path after leaving native Art Mode.
// No power, volume, receiver, ARC/eARC, HDMI input switching or discovery commands.
var fs=require('fs'),atomic=require('./atomic-file.js');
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
Gate.prototype.sample=function(s){var yes=this.previous==='art'&&s==='hdmi1';this.previous=s;return yes;};
// All preconditions are checked again inside the same root shell immediately before
// the single write. Never guess receiver/device indexes or route a different port.
var REPAIR=[
 'B=/usr/bin/buxton2ctl',
 'get(){ "$B" get memory "$1" 2>/dev/null; }',
 'is_hdmi1(){ [ "$(get '+FRONT+')" = "[memory] '+FRONT+' = String: '+VIEWER+'" ] && [ "$(get '+SOURCE+')" = "[memory] '+SOURCE+' = Int32: 13" ] && [ "$(get '+TEXT+')" = "[memory] '+TEXT+' = String: SOURCE_TYPE_HDMI1" ] && [ "$(get '+POWER+')" = "[memory] '+POWER+' = Int32: 1" ]; }',
 'cec(){ busctl --timeout=2 --no-pager call org.tizen.tv.hdmicec /org/tizen/tv/hdmicec org.tizen.tv.HdmiCec "$@"; }',
 'skip(){ echo "SKIP|$1"; exit 0; }',
 'is_hdmi1 || skip state-changed',
 '[ "$(cec IsEnable)" = "i 1" ] || skip cec-disabled-or-unavailable',
 '[ "$(cec HasActiveSource)" = "i 0" ] || skip active-source-present-or-unknown',
 'count=$(cec GetDeviceCount b true) || skip devices-unavailable',
 'set -- $count; [ "$1" = ii ] && [ "$2" = 0 ] || skip devices-unavailable',
 'case "$3" in 1|2|3|4|5|6|7|8|9|10|11|12|13|14|15|16) n=$3;; *) skip invalid-device-count;; esac',
 'i=0; found=0; while [ "$i" -lt "$n" ]; do name=$(cec GetDeviceName i "$i") || skip device-unavailable; port=$(cec GetDevicePortNum i "$i") || skip device-unavailable; if [ "$name" = \'is 0 "Kodi"\' ] && [ "$port" = "ii 0 1" ]; then found=$((found+1)); fi; i=$((i+1)); done',
 '[ "$found" = 1 ] || skip Kodi-not-uniquely-on-HDMI1',
 'is_hdmi1 || skip state-changed',
 '[ "$(cec HasActiveSource)" = "i 0" ] || skip active-source-present-or-unknown',
 '# The only mutation, user tested on the target TV:',
 'result=$(cec SetDeviceStreamPathByHdmiPort i 1) || exit 1',
 'echo "SENT|$result"',
 'sleep 1',
 'echo "ACTIVE|$(cec GetActiveDeviceName)"',
 'echo "HAS|$(cec HasActiveSource)"',
 'echo "ARC|$(cec IsReceiverConnectedInARCPort)"'
].join('\n');
function checked(r){if(!r||r.exit_code!==0||r.timed_out)throw Error('CEC root command failed or timed out');return String(r.stdout||'');}
function Repair(opts){
    opts=opts||{};this.file=opts.file||'/opt/usr/home/owner/share/vetro-cec-repair.json';this.execute=opts.execute;this.ready=opts.ready||function(){return true;};
    this.enabled=false;this.running=false;this.busy=false;this.gen=0;this.gate=new Gate();this.current='unknown';this.last=null;this.note='Disabled';
    try{var p=JSON.parse(fs.readFileSync(this.file,'utf8'));this.enabled=p.enabled===true;}catch(e){if(e.code!=='ENOENT')this.note='Saved configuration unreadable; disabled';}
}
Repair.prototype.status=function(){return {enabled:this.enabled,current:this.current,note:this.note,last:this.last,busy:this.busy,port:1,expectedDevice:'Kodi'};};
Repair.prototype.start=function(){this.running=true;this.schedule(0);};
Repair.prototype.stop=function(){this.running=false;this.gen++;clearTimeout(this.timer);this.timer=null;this.gate=new Gate();this.current='unknown';};
Repair.prototype.save=function(enabled){if(typeof enabled!=='boolean')throw Error('Expected enabled boolean');atomic.write(fs,this.file,JSON.stringify({enabled:enabled}),{mode:384});this.stop();this.enabled=enabled;this.note=enabled?'Waiting for native Art Mode':'Disabled';this.start();return this.status();};
Repair.prototype.schedule=function(ms){var self=this;clearTimeout(this.timer);if(!this.running||!this.enabled)return;this.timer=setTimeout(function(){self.timer=null;self.tick();},ms);if(this.timer.unref)this.timer.unref();};
Repair.prototype.tick=function(){
    var self=this;if(!this.running||!this.enabled)return Promise.resolve();
    if(this.busy||!this.ready()){this.gate=new Gate();this.schedule(1000);return Promise.resolve();}
    var gen=this.gen;function live(){return self.running&&self.enabled&&self.gen===gen;}
    this.busy=true;
    return Promise.resolve().then(function(){return self.execute(READ,3000,live);}).then(function(r){
        if(!live())return;self.current=state(checked(r));var recover=self.gate.sample(self.current);
        if(!recover){if(self.current==='art')self.note='Art Mode observed; waiting for HDMI 1';return;}
        self.note='Checking HDMI 1 CEC source';
        return self.execute(REPAIR,20000,live).then(function(x){
            if(!live())return;
            var t=checked(x),skip=/^SKIP\|(.+)$/m.exec(t);
            if(skip){self.note='Skipped: '+skip[1];return;}
            if(!/^SENT\|i -?\d+$/m.test(t)){self.note='CEC command response unknown; check CEC and ARC';return;}
            self.last=new Date().toISOString();
            self.note=/^HAS\|i 1$/m.test(t)&&/^ACTIVE\|is 0 "Kodi"$/m.test(t)?'Kodi CEC source verified':'CEC command returned; source not yet verified';
            if(!/^ARC\|i 1$/m.test(t))self.note+=' · ARC not confirmed';
        });
    }).catch(function(e){if(live()){self.note=e.message;self.gate=new Gate();}}).finally(function(){self.busy=false;if(live())self.schedule(self.current==='art'?750:2500);else if(self.running&&self.enabled)self.schedule(1000);});
};
module.exports={Repair:Repair,Gate:Gate,state:state,READ:READ,REPAIR:REPAIR};
