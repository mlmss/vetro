'use strict';
// Manual Art power only. No wake scheduling, sensor listeners, checkpoints or boot work.
var F='memory/appfw/current_fullscreen_appid',P='memory/pm/state';
var SHELL=[
 'get(){ /usr/bin/buxton2ctl get memory "$1" 2>/dev/null; }',
 'display(){ busctl --timeout=2 --no-pager call org.tizen.system.deviced /Org/Tizen/System/DeviceD/Display org.tizen.system.deviced.display "$1"; }',
 'readstate(){ get '+F+'; get '+P+'; display GetAmbientMode; display GetAmbientType; display GetScreenState; display GetState; }'
].join('\n');
// Preserve the six stdout reads and the final exit code. Label each read on
// stderr so missing output or a D-Bus failure is diagnosable without extra polling.
var READ=SHELL+'\n'+[
 'report(){ label="$1"; shift; "$@"; result=$?; printf "VETRO_READ %s exit=%s\\n" "$label" "$result" >&2; return "$result"; }',
 'report foreground /usr/bin/buxton2ctl get memory '+F,
 'report pm /usr/bin/buxton2ctl get memory '+P,
 'report ambient-mode display GetAmbientMode',
 'report ambient-type display GetAmbientType',
 'report screen-state display GetScreenState',
 'report display-state display GetState'
].join('\n');
var READ_OK='VETRO_READ foreground exit=0\nVETRO_READ pm exit=0\nVETRO_READ ambient-mode exit=0\nVETRO_READ ambient-type exit=0\nVETRO_READ screen-state exit=0\nVETRO_READ display-state exit=0';
function complete(r){return r&&r.exit_code===0&&!r.timed_out&&String(r.stderr||'').trim()===READ_OK;}
function decode(r){
 if(!r||r.exit_code!==0||r.timed_out)return 'unknown';
 var t=String(r.stdout||'').trim().split(/\r?\n/);
 if(t.length!==6)return 'unknown';
 if(t[0]!=='[memory] '+F+' = String: org.tizen.art-app')return 'other';
 if(t[1]==='[memory] '+P+' = Int32: 4'&&t.slice(2).join('|')==='s "lowpower"|i 4|i 0|s "suspend"')return 'asleep';
 if(complete(r)&&t[1]==='[memory] '+P+' = Int32: 4'&&t.slice(2).join('|')==='s "lowpower"|i 0|i 0|s "suspend"')return 'deep';
 if(complete(r)&&t[1]==='[memory] '+P+' = Int32: 4'&&t.slice(2).join('|')==='s "off"|i 0|i 0|s "standby"')return 'deep-transition';
 if(t[1]==='[memory] '+P+' = Int32: 1'&&t.slice(2).join('|')==='s "fullpower"|i 4|i 1|s "lcdon"')return 'awake';
 // On-device trace: native Art sleep passes through this exact, successful
 // standby snapshot for ~17 s. It is not a wakeable state.
 if(t[1]==='[memory] '+P+' = Int32: 4'&&t.slice(2).join('|')==='s "fullpower"|i 4|i 0|s "standby"'&&
    String(r.stderr||'').trim()==='VETRO_READ foreground exit=0\nVETRO_READ pm exit=0\nVETRO_READ ambient-mode exit=0\nVETRO_READ ambient-type exit=0\nVETRO_READ screen-state exit=0\nVETRO_READ display-state exit=0')return 'standby';
 // DeviceD and VCONF are separate reads; their values need not change atomically.
 // Only tolerate mixed known Art values, never incomplete reads or another app.
 if((t[1]==='[memory] '+P+' = Int32: 1'||t[1]==='[memory] '+P+' = Int32: 4')&&
    (t[2]==='s "fullpower"'||t[2]==='s "lowpower"')&&t[3]==='i 4'&&
    (t[4]==='i 0'||t[4]==='i 1')&&(t[5]==='s "suspend"'||t[5]==='s "lcdon"'))return 'transition';
 return 'unknown';
}
// Photo watches may share a fresh read, but photo API requests must read again.
function photoState(r){
 var state=decode(r);
 if(state==='awake')return 'art-awake';
 if(state==='asleep'||state==='standby'||state==='deep'||state==='deep-transition')return 'art-asleep';
 if(state==='other'&&String(r.stdout||'').trim().split(/\r?\n/)[1]==='[memory] '+P+' = Int32: 1')return 'other';
 return 'unknown';
}
// We only accept the complete, device-tested awake/sleep snapshots.
// Re-read after the one key and one fixed wait, never retry a toggle.
var POWER_SHELL=SHELL+'\n'+[
 `awake(){ [ "$(get ${F})" = "[memory] ${F} = String: org.tizen.art-app" ] && [ "$(get ${P})" = "[memory] ${P} = Int32: 1" ] && [ "$(display GetAmbientMode)" = 's "fullpower"' ] && [ "$(display GetAmbientType)" = "i 4" ] && [ "$(display GetScreenState)" = "i 1" ] && [ "$(display GetState)" = 's "lcdon"' ]; }`,
 `asleep(){ [ "$(get ${F})" = "[memory] ${F} = String: org.tizen.art-app" ] && [ "$(get ${P})" = "[memory] ${P} = Int32: 4" ] && [ "$(display GetAmbientMode)" = 's "lowpower"' ] && [ "$(display GetAmbientType)" = "i 4" ] && [ "$(display GetScreenState)" = "i 0" ] && [ "$(display GetState)" = 's "suspend"' ]; }`,
 'if awake; then echo ART_ALREADY_AWAKE; else',
 '  asleep || { echo ART_STATE_UNSUPPORTED; exit 3; }',
 '  /usr/bin/input_keyevent XF86PowerOff || exit 4',
 '  sleep 5',
 '  awake || { echo ART_WAKE_UNCONFIRMED; exit 5; }',
 '  echo ART_AWAKE_CONFIRMED',
 'fi'
].join('\n');
var ON=POWER_SHELL;
var OFF=POWER_SHELL+'\n'+[
 'awake || { echo ART_STATE_CHANGED; exit 3; }',
 'result=$(busctl --timeout=3 --no-pager call org.tizen.system.deviced /Org/Tizen/System/DeviceD/Power org.tizen.system.deviced.power PowerOff i 1073741863) || exit 4',
 '[ "$result" = "i 0" ] || { echo ART_OFF_REFUSED; exit 4; }',
 'echo ART_OFF_ACCEPTED'
].join('\n');
function Controller(opts){this.execute=opts.execute;this.available=opts.available||function(){return true;};this.busy=false;this.last=null;}
Controller.prototype.status=function(){return {busy:this.busy,last:this.last,available:this.available()};};
Controller.prototype.run=function(action){
 var self=this;
 if(action!=='on'&&action!=='off')return Promise.reject(Error('Unknown Art power action'));
 if(this.busy||!this.available())return Promise.reject(Error('Art power or another TV operation is busy or unavailable'));
 this.busy=true;
 return Promise.resolve().then(function(){return self.execute(action==='on'?ON:OFF,30000,function(){return self.available();});}).then(function(r){
  var out=String(r&&r.stdout||'').trim().split(/\r?\n/),last=out[out.length-1];
  if(!r||r.exit_code!==0||r.timed_out||!(action==='off'?last==='ART_OFF_ACCEPTED':last==='ART_ALREADY_AWAKE'||last==='ART_AWAKE_CONFIRMED')){
   var reason=last==='ART_STATE_UNSUPPORTED'||last==='ART_STATE_CHANGED'?'Native Art state not confirmed; no further power action':last==='ART_WAKE_UNCONFIRMED'?'Art wake not confirmed; no second power action':'Power command refused or interrupted; no retry';
   throw Error(reason);
  }
  self.last={action:action,ok:true,message:action==='off'?'TV power-off request accepted.':'Art Mode confirmed awake.'};return self.last;
 }).catch(function(e){self.last={action:action,ok:false,message:e.message};throw e;}).finally(function(){self.busy=false;});
};
module.exports={READ:READ,photoState:photoState,ON:ON,OFF:OFF,Controller:Controller};
