'use strict';
// Session-local opt-in. The wake controller supplies fresh native state and its
// existing authenticated light stream; no new native polling or observer.
var DEFAULT={enabled:false,threshold:2,delaySeconds:60};
function validate(p){
 if(p===undefined||p===null)return Object.assign({},DEFAULT);
 if(!p||typeof p.enabled!=='boolean'||!Number.isInteger(p.threshold)||p.threshold<0||p.threshold>100||!Number.isInteger(p.delaySeconds)||p.delaySeconds<15||p.delaySeconds>600)throw Error('Night mode requires a raw threshold 0–100 and delay 15–600 seconds');
 return {enabled:p.enabled,threshold:p.threshold,delaySeconds:p.delaySeconds};
}
function Night(p){this.config=validate(p);this.since=null;this.last=null;this.lightEpoch=0;this.attempted=false;this.sent=0;this.pending=false;this.requestAt=null;this.note=this.config.enabled?'Waiting for confirmed awake Art':'Disabled';}
Night.prototype.clearDwell=function(){this.since=null;this.last=null;};
Night.prototype.light=function(v){if(this.config.enabled&&(!Number.isFinite(v)||v>this.config.threshold)){this.lightEpoch++;this.clearDwell();}};
Night.prototype.observe=function(state,now,light,ready){
 if(!this.config.enabled)return false;
 if(state==='asleep'||state==='other'){
  this.clearDwell();this.attempted=false;
  if(this.pending&&state==='asleep')this.note='Native Art sleep confirmed';else this.note=state==='asleep'?'Art asleep':'Outside Art Mode';
  this.pending=false;this.requestAt=null;return false;
 }
 if(this.attempted){this.clearDwell();if(this.pending&&now-this.requestAt>45000){this.pending=false;this.note='Sleep not confirmed; no repeat in this awake phase';}return false;}
 if(state!=='awake'||!ready||!Number.isFinite(light)||light>this.config.threshold){
  this.clearDwell();this.note=state!=='awake'||!ready?'Waiting for confirmed awake Art and fresh sensors':'Light above night threshold';return false;
 }
 // No unbounded elapsed time across a native read or transport gap.
 if(this.last===null||now-this.last>5000)this.since=now;
 this.last=now;
 if(now-this.since<this.config.delaySeconds*1000){this.note='Darkness countdown';return false;}
 this.attempted=true;this.clearDwell();this.note='Sending one native Art sleep request';return true;
};
Night.prototype.finish=function(r,now){
 if(r&&r.exit_code===0&&!r.timed_out&&String(r.stdout||'').trim()==='i 0'){
  this.sent++;this.pending=true;this.requestAt=now;this.note='Sleep request accepted; waiting for native sleep';
 }else{this.config.enabled=false;this.clearDwell();this.note='Sleep rejected or uncertain; night mode stopped (no retry)';}
};
Night.prototype.stop=function(note){this.clearDwell();if(this.config.enabled){this.config.enabled=false;this.note=note||'Night mode stopped with trial';}this.pending=false;};
Night.prototype.status=function(now){return {enabled:this.config.enabled,threshold:this.config.threshold,delaySeconds:this.config.delaySeconds,elapsedSeconds:this.since===null?0:Math.floor((now-this.since)/1000),sent:this.sent,note:this.note};};
// Exact power reason observed in the native Art sleep trace and verified on
// the target device. The root shell independently rechecks all six awake values.
var SLEEP=[
 'get(){ /usr/bin/buxton2ctl get memory "$1" 2>/dev/null; }',
 'display(){ busctl --timeout=2 --no-pager call org.tizen.system.deviced /Org/Tizen/System/DeviceD/Display org.tizen.system.deviced.display "$1"; }',
 '[ "$(get memory/appfw/current_fullscreen_appid)" = "[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.art-app" ] || exit 3',
 '[ "$(get memory/pm/state)" = "[memory] memory/pm/state = Int32: 1" ] || exit 3',
 '[ "$(display GetAmbientMode)" = \'s "fullpower"\' ] || exit 3',
 '[ "$(display GetAmbientType)" = "i 4" ] || exit 3',
 '[ "$(display GetScreenState)" = "i 1" ] || exit 3',
 '[ "$(display GetState)" = \'s "lcdon"\' ] || exit 3',
 '[ "$(get memory/pm/state)" = "[memory] memory/pm/state = Int32: 1" ] || exit 3',
 '[ "$(get memory/appfw/current_fullscreen_appid)" = "[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.art-app" ] || exit 3',
 'busctl --timeout=2 --no-pager call org.tizen.system.deviced /Org/Tizen/System/DeviceD/Power org.tizen.system.deviced.power PowerOff i 1073741850'
].join('\n');
module.exports={Night:Night,validate:validate,SLEEP:SLEEP};
