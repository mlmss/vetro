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
// Exact, device-tested snapshots. Keep the wake key and later power-off
// in separate root calls: the key can terminate the original root command.
var POWER_SHELL=SHELL+'\n'+[
 `awake(){ [ "$(get ${F})" = "[memory] ${F} = String: org.tizen.art-app" ] && [ "$(get ${P})" = "[memory] ${P} = Int32: 1" ] && [ "$(display GetAmbientMode)" = 's "fullpower"' ] && [ "$(display GetAmbientType)" = "i 4" ] && [ "$(display GetScreenState)" = "i 1" ] && [ "$(display GetState)" = 's "lcdon"' ]; }`,
 `asleep(){ [ "$(get ${F})" = "[memory] ${F} = String: org.tizen.art-app" ] && [ "$(get ${P})" = "[memory] ${P} = Int32: 4" ] && [ "$(display GetAmbientMode)" = 's "lowpower"' ] && [ "$(display GetAmbientType)" = "i 4" ] && [ "$(display GetScreenState)" = "i 0" ] && [ "$(display GetState)" = 's "suspend"' ]; }`
].join('\n');
// Observed after deliberate overnight off on 2027-01-02. Do not change AmbientType.
var DEEP_SHELL=POWER_SHELL+'\n'+[
 `deep(){ [ "$(get ${F})" = "[memory] ${F} = String: org.tizen.art-app" ] && [ "$(get ${P})" = "[memory] ${P} = Int32: 4" ] && [ "$(display GetAmbientMode)" = 's "lowpower"' ] && [ "$(display GetAmbientType)" = "i 0" ] && [ "$(display GetScreenState)" = "i 0" ] && [ "$(display GetState)" = 's "suspend"' ]; }`,
 `tv(){ [ "$(get ${F})" = "[memory] ${F} = String: org.tizen.tv-viewer" ] && [ "$(get ${P})" = "[memory] ${P} = Int32: 1" ] && [ "$(display GetAmbientMode)" = 's "off"' ] && [ "$(display GetAmbientType)" = "i 0" ] && [ "$(display GetScreenState)" = "i 1" ] && [ "$(display GetState)" = 's "lcdon"' ]; }`
].join('\n');
var ON_DEEP=DEEP_SHELL+'\n'+[
 'if awake; then echo ART_ALREADY_AWAKE; exit 0; fi',
 'deep || { echo ART_STATE_UNSUPPORTED; exit 3; }',
 'echo ART_DEEP_WAKE_DISPATCHING',
 '/usr/bin/input_keyevent XF86PowerOff'
].join('\n');
var CHECK_DEEP_WAKE=DEEP_SHELL+'\n'+[
 'if awake; then echo ART_AWAKE_CONFIRMED; exit 0; fi',
 'tv || { echo ART_WAKE_UNCONFIRMED; exit 3; }',
 'echo TV_AWAKE_CONFIRMED'
].join('\n');
var ENTER_ART=DEEP_SHELL+'\n'+[
 'if awake; then echo ART_ALREADY_AWAKE; exit 0; fi',
 'tv || { echo ART_STATE_CHANGED; exit 3; }',
 'echo ART_ENTER_DISPATCHING',
 '/usr/bin/input_keyevent XF86PowerOff'
].join('\n');
var ON=POWER_SHELL+'\n'+[
 'if awake; then echo ART_ALREADY_AWAKE; exit 0; fi',
 'asleep || { echo ART_STATE_UNSUPPORTED; exit 3; }',
 'echo ART_WAKE_DISPATCHING',
 '/usr/bin/input_keyevent XF86PowerOff'
].join('\n');
var CHECK=POWER_SHELL+'\n'+[
 'awake || { echo ART_WAKE_UNCONFIRMED; exit 3; }',
 'echo ART_AWAKE_CONFIRMED'
].join('\n');
var OFF=POWER_SHELL+'\n'+[
 'awake || { echo ART_STATE_CHANGED; exit 3; }',
 'echo ART_OFF_DISPATCHING',
 'result=$(busctl --timeout=3 --no-pager call org.tizen.system.deviced /Org/Tizen/System/DeviceD/Power org.tizen.system.deviced.power PowerOff i 1073741863) || exit 4',
 '[ "$result" = "i 0" ] || { echo ART_OFF_REFUSED; exit 4; }',
 'echo ART_OFF_ACCEPTED'
].join('\n');
function marker(r,s){return String(r&&r.stdout||'').trim().split(/\r?\n/).indexOf(s)>=0;}
function success(r,s){return !!r&&r.exit_code===0&&!r.timed_out&&marker(r,s);}
function Controller(opts){this.execute=opts.execute;this.available=opts.available||function(){return true;};this.delay=opts.delay||function(ms){return new Promise(function(resolve){setTimeout(resolve,ms);});};this.busy=false;this.last=null;}
Controller.prototype.status=function(){return {busy:this.busy,last:this.last,available:this.available()};};
// Only during a requested command, at most twelve checks over about 60 seconds.
// Never retry a dispatched key. Deep ON alone may enter Art from independently confirmed TV mode.
Controller.prototype.confirmAwake=function(allowTv){
 var self=this,attempts=0,tvReads=0,deadline=Date.now()+60000;
 function check(){
  return self.delay(5000).then(function(){
   attempts++;
   if(!self.available())return false;
   return Promise.resolve().then(function(){return self.execute(allowTv?CHECK_DEEP_WAKE:CHECK,6000,function(){return self.available();});}).then(function(r){
    if(success(r,'ART_AWAKE_CONFIRMED'))return 'art';
    if(allowTv&&success(r,'TV_AWAKE_CONFIRMED'))return 'tv';
    return false;
   },function(){return false;});
  }).then(function(state){
   if(state==='art')return 'art';
   // Two consecutive exact TV snapshots, separated by the 5 s delay.
   tvReads=state==='tv'?tvReads+1:0;
   if(tvReads>=2)return 'tv';
   if(attempts<12&&Date.now()<deadline)return check();
   throw Error('Art wake not confirmed after waiting for root; no further power action');
  });
 }
 return check();
};
Controller.prototype.run=function(action){
 var self=this;
 if(action!=='on'&&action!=='off')return Promise.reject(Error('Unknown Art power action'));
 if(this.busy||!this.available())return Promise.reject(Error('Art power or another TV operation is busy or unavailable'));
 this.busy=true;
 var deadline=Date.now()+(action==='on'?160000:85000);
 function dispatch(cmd,timeout){return Promise.resolve().then(function(){return self.execute(cmd,timeout,function(){return Date.now()<deadline&&self.available();});});}
 function deepWake(){
  // Fallback only after the normal guard explicitly refused; it sent no key.
  // Never run this path for OFF or after a normal wake attempt.
  return dispatch(ON_DEEP,10000).then(function(r){
   if(success(r,'ART_ALREADY_AWAKE'))return 'art';
   if(marker(r,'ART_STATE_UNSUPPORTED'))throw Error('Native Art state not confirmed; no power action');
   return self.confirmAwake(true);
  },function(){return self.confirmAwake(true);}).then(function(state){
   if(state!=='tv')return;
   if(!self.available())throw Error('Root unavailable; Art entry not sent');
   return dispatch(ENTER_ART,10000).then(function(r){
    if(success(r,'ART_ALREADY_AWAKE'))return;
    if(marker(r,'ART_STATE_CHANGED'))throw Error('TV state changed; Art entry not sent');
    return self.confirmAwake();
   },function(){return self.confirmAwake();});
  });
 }
 return dispatch(ON,10000).then(function(r){
  if(success(r,'ART_ALREADY_AWAKE'))return true;
  if(marker(r,'ART_STATE_UNSUPPORTED')){
   if(action==='on'&&r.exit_code===3&&!r.timed_out)return deepWake();
   throw Error('Native Art state not confirmed; no power action');
  }
  // Return code is not proof of failure: this key can visibly wake the TV while
  // the command loses its root session. Wait and independently verify the screen.
  return self.confirmAwake();
 },function(){return self.confirmAwake();}).then(function(){
  if(action==='on')return;
  if(!self.available())throw Error('Root unavailable; power-off not sent');
  return dispatch(OFF,10000).then(function(r){
   if(success(r,'ART_OFF_ACCEPTED'))return;
   if(marker(r,'ART_STATE_CHANGED'))throw Error('Art state changed; power-off not sent');
   throw Error('Power-off request refused or not confirmed; no retry');
  },function(){throw Error('Power-off request not confirmed; no retry');});
 }).then(function(){
  self.last={action:action,ok:true,message:action==='off'?'TV power-off request accepted.':'Art Mode confirmed awake.'};return self.last;
 }).catch(function(e){self.last={action:action,ok:false,message:e.message};throw e;}).finally(function(){self.busy=false;});
};
module.exports={READ:READ,photoState:photoState,ON:ON,CHECK:CHECK,ON_DEEP:ON_DEEP,CHECK_DEEP_WAKE:CHECK_DEEP_WAKE,ENTER_ART:ENTER_ART,OFF:OFF,Controller:Controller};
