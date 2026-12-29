'use strict';
// Opt-in trial or continuous recovery. Sensors report only;
// the service owns the single guarded wake decision and passive remote listeners.
var net=require('net'),crypto=require('crypto'),path=require('path'),fs=require('fs'),atomic=require('./atomic-file.js'),dotnet=require('./dotnet.js');
var Bridge=require('./physical-input.js').Bridge,nightModule=require('./art-night.js');
// Flush the provenance before a possible power transition; atomic rename alone
// does not ensure the manual-off invalidation has reached persistent storage.
function durable(file,data){
 var tmp=file+'.tmp',fd=null,dir=null;
 try{fd=fs.openSync(tmp,'w',384);fs.fchmodSync(fd,384);fs.writeFileSync(fd,data);fs.fsyncSync(fd);fs.closeSync(fd);fd=null;fs.renameSync(tmp,file);dir=fs.openSync(path.dirname(file),'r');fs.fsyncSync(dir);fs.closeSync(dir);dir=null;}
 finally{if(fd!==null)try{fs.closeSync(fd);}catch(e){}if(dir!==null)try{fs.closeSync(dir);}catch(e){}try{fs.unlinkSync(tmp);}catch(e){}}
}
function History(file,boot,clock){
 this.file=file;this.clock=clock||Date.now;this.error=null;this.data={boot:null,checkpoint:null,events:[]};
 if(file){try{var d=JSON.parse(fs.readFileSync(file,'utf8'));if(d&&Array.isArray(d.events))this.data={boot:d.boot||null,checkpoint:d.checkpoint||null,events:d.events.slice(-80)};}catch(e){if(e.code!=='ENOENT')this.error='Wake history unreadable';}}
 this.boot=boot||null;var changed=!!(this.boot&&this.data.boot&&this.boot!==this.data.boot);
 this.data.boot=this.boot;this.event(changed?'TV boot changed':'Wake service started');
}
History.prototype.write=function(){
 if(!this.file)return false;
 try{durable(this.file,JSON.stringify(this.data));this.error=null;return true;}catch(e){this.error='Wake history could not be saved';this.data.checkpoint=null;try{fs.unlinkSync(this.file);}catch(x){}return false;}
};
History.prototype.event=function(message){
 this.data.events.push({time:new Date(this.clock()).toISOString(),event:String(message).slice(0,180)});this.data.events=this.data.events.slice(-80);return this.write();
};
History.prototype.mark=function(){
 if(!this.boot||!this.file||this.clock()<1577836800000)return false;
 this.data.checkpoint={boot:this.boot,at:this.clock()};return this.event('Automatic night sleep confirmed and saved');
};
History.prototype.clear=function(reason){
 if(!this.data.checkpoint)return true;
 this.data.checkpoint=null;return this.event(reason||'Sleep checkpoint invalidated');
};
History.prototype.eligible=function(){
 var c=this.data.checkpoint,age=c?this.clock()-c.at:-1;
 return !!(c&&this.boot&&typeof c.boot==='string'&&c.boot!==this.boot&&Number.isFinite(age)&&age>=0&&age<=24*3600000&&!this.error);
};
History.prototype.current=function(){var c=this.data.checkpoint,age=c?this.clock()-c.at:-1;return !!(c&&this.boot&&c.boot===this.boot&&Number.isFinite(age)&&age>=0&&age<=24*3600000&&!this.error);};
History.prototype.consume=function(){
 if(!this.eligible())return false;
 this.data.checkpoint=null;return this.event('Night sleep checkpoint consumed; one recovery after TV reboot');
};
function bootId(){try{return fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()||null;}catch(e){return null;}}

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
var GUARD=SHELL+'\n'+[
 '[ "$(get '+F+')" = "[memory] '+F+' = String: org.tizen.art-app" ] || exit 3',
 '[ "$(get '+P+')" = "[memory] '+P+' = Int32: 4" ] || exit 3',
 '[ "$(display GetAmbientMode)" = \'s "lowpower"\' ] || exit 3',
 '[ "$(display GetAmbientType)" = "i 4" ] || exit 3',
 '[ "$(display GetScreenState)" = "i 0" ] || exit 3',
 '[ "$(display GetState)" = \'s "suspend"\' ] || exit 3',
 '[ "$(get '+P+')" = "[memory] '+P+' = Int32: 4" ] || exit 3',
 '[ "$(get '+F+')" = "[memory] '+F+' = String: org.tizen.art-app" ] || exit 3',
 '/usr/bin/input_keyevent XF86PowerOff'
].join('\n');
var DEEP_GUARD=GUARD.replace('= "i 4"','= "i 0"');
var RETURN_GUARD=SHELL+'\n'+[
 '[ "$(get '+F+')" = "[memory] '+F+' = String: org.tizen.tv-viewer" ] || exit 3',
 '[ "$(get '+P+')" = "[memory] '+P+' = Int32: 1" ] || exit 3',
 '[ "$(get memory/system/source_type)" = "[memory] memory/system/source_type = Int32: 13" ] || exit 3',
 '[ "$(get memory/tvs/sourcetype)" = "[memory] memory/tvs/sourcetype = String: SOURCE_TYPE_HDMI1" ] || exit 3',
 '[ "$(display GetScreenState)" = "i 1" ] || exit 3',
 '[ "$(display GetState)" = \'s "lcdon"\' ] || exit 3',
 '[ "$(get '+P+')" = "[memory] '+P+' = Int32: 1" ] || exit 3',
 '[ "$(get '+F+')" = "[memory] '+F+' = String: org.tizen.tv-viewer" ] || exit 3',
 '[ "$(get memory/system/source_type)" = "[memory] memory/system/source_type = Int32: 13" ] || exit 3',
 '[ "$(get memory/tvs/sourcetype)" = "[memory] memory/tvs/sourcetype = String: SOURCE_TYPE_HDMI1" ] || exit 3',
 '/usr/bin/input_keyevent XF86PowerOff'
].join('\n');
var READ_OK='VETRO_READ foreground exit=0\nVETRO_READ pm exit=0\nVETRO_READ ambient-mode exit=0\nVETRO_READ ambient-type exit=0\nVETRO_READ screen-state exit=0\nVETRO_READ display-state exit=0';
function complete(r){return r&&r.exit_code===0&&!r.timed_out&&String(r.stderr||'').trim()===READ_OK;}
function interruptedArt(r){return r&&r.exit_code===143&&!r.timed_out&&String(r.stdout||'').trim()==='[memory] '+F+' = String: org.tizen.art-app\n[memory] '+P+' = Int32: 4'&&String(r.stderr||'').trim()==='VETRO_READ foreground exit=0\nVETRO_READ pm exit=0';}
function kodi(r){var t=String(r&&r.stdout||'').trim().split(/\r?\n/);return complete(r)&&t.length===6&&t[0]==='[memory] '+F+' = String: org.tizen.tv-viewer'&&t[1]==='[memory] '+P+' = Int32: 1'&&t[4]==='i 1'&&t[5]==='s "lcdon"';}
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
function Gate(){this.state='unknown';this.armed=false;this.awakeSince=null;this.waitSince=null;this.lastPower=null;this.needAway=false;this.attempted=false;this.transitionSince=null;this.transitionLimit=15000;this.history=[];this.blockReason='Not armed';}
Gate.prototype.power=function(now){this.lastPower=now;this.blockReason='Physical power key';this.armed=false;this.awakeSince=null;this.waitSince=null;if(this.state!=='asleep')this.needAway=true;};
Gate.prototype.sample=function(state,now,eligible){
 var old=this.state;this.state=state;
 if(old!==state){this.history.push(state);if(this.history.length>8)this.history.shift();}
 if(state!=='awake')this.awakeSince=null;
 // An exact standby reading extends the existing transition budget only
 // before its original deadline. Never reset the clock between mixed states.
 if(state==='transition'||state==='standby'||state==='deep-transition'){
  if(this.transitionSince===null){this.transitionSince=now;this.transitionLimit=15000;}
  if(now-this.transitionSince>this.transitionLimit){this.armed=false;this.needAway=true;this.blockReason='Art transition exceeded '+(this.transitionLimit/1000)+' s';}
  else if(state==='standby'||state==='deep-transition')this.transitionLimit=30000;
  this.waitSince=null;
  return false;
 }
 // Enforce the deadline even if the next sample arrives after a long gap.
 if(this.transitionSince!==null&&now-this.transitionSince>this.transitionLimit){this.armed=false;this.needAway=true;this.blockReason='Art transition exceeded '+(this.transitionLimit/1000)+' s';}
 this.transitionSince=null;this.transitionLimit=15000;
 if(state==='unknown'){this.armed=false;this.waitSince=null;this.needAway=true;this.blockReason='Unrecognized native state';return false;}
 if(state==='other'){this.armed=false;this.waitSince=null;this.needAway=false;this.blockReason='Left Art Mode';return false;}
 if(state==='awake'){
  if(old==='asleep'||old==='deep'){this.needAway=false;this.attempted=false;}
  if(this.awakeSince===null)this.awakeSince=now;
  if(!this.needAway&&now-this.awakeSince>=5000&&(this.lastPower===null||now-this.lastPower>=5000)){this.armed=true;this.blockReason='';}
  this.waitSince=null;return false;
 }
 // Only a sleep observed after confirmed awake can be acted on. Never arm on a black screen.
 if(this.needAway){this.needAway=false;this.armed=false;}
 if(!this.armed||this.attempted||!eligible){this.waitSince=null;return false;}
 if(this.waitSince===null)this.waitSince=now;
 if(now-this.waitSince<5000)return false;
 this.attempted=true;this.armed=false;this.blockReason='Trial attempt';return true;
};
function quote(s){return "'"+String(s).replace(/'/g,"'\\''")+"'";}
function monotonic(){var t=process.hrtime();return t[0]*1000+t[1]/1e6;}
function Recovery(opts){
 this.file=opts.file||null;this.history=new History(this.file?this.file+'.history.json':null,opts.bootId===undefined?bootId():opts.bootId,opts.wallClock);this.saved=null;this.continuous=false;this.bootReading=false;this.physicalPause=false;this.physicalAway=false;this.powerSerial=0;this.storeError=null;
 if(this.file){try{var p=JSON.parse(fs.readFileSync(this.file,'utf8'));if(p&&p.enabled===true&&Number.isInteger(p.threshold)&&p.threshold>=0&&p.threshold<=100)this.saved={enabled:true,threshold:p.threshold,night:nightModule.validate(p.night),resumeNight:p.resumeNight===true};}catch(e){if(e.code!=='ENOENT')this.storeError='Saved recovery settings unreadable';}}
 this.night=new nightModule.Night();this.execute=opts.execute;this.inventory=opts.inventory;this.available=opts.available;this.ready=opts.ready;this.rootConnected=opts.rootConnected||opts.available;this.permitted=opts.permitted||function(){return true;};this.now=opts.now||monotonic;this.makeBridge=opts.makeBridge||function(cb,hooks){return new Bridge(opts.execute,cb,hooks);};this.enabled=false;this.threshold=3;this.dry=true;this.daily=false;this.awaitingWake=null;this.latestNative=null;this.note=this.saved?'Waiting for native awake Art to resume continuous recovery':'Disabled';this.gen=0;this.gate=new Gate();this.reading=false;this.remotes=[];this.last=null;this.sample=null;this.sent=0;this.trace=[];this.lastUnknown=null;this.rootGap=null;this.reconnects=0;this.sensorEpoch=0;this.sensorGap=null;this.sensorRetries=0;this.sensorReconnects=0;this.sensorConnecting=false;this.sensorRetryAt=0;this.sensorReason=null;this.wakeRootExtended=false;this.wakeConfirmations=0;this.started=false;this.remoteEpoch=0;this.remoteGap=null;this.remoteReconnects=0;this.remoteRetries=0;this.remoteRetryAt=0;this.deepGapUntil=null;this.deepTransitionAt=null;this.returnPlan=null;this.returnKeys=0;
}
Recovery.prototype.status=function(){return {continuous:this.continuous,saved:this.saved?{threshold:this.saved.threshold,night:Object.assign({},this.saved.night),resumeNight:this.saved.resumeNight===true}:null,wakeHistory:this.history.data.events.slice(),historyError:this.history.error,nightCheckpoint:!!this.history.data.checkpoint,physicalPause:this.physicalPause,storeError:this.storeError,night:this.night.status(this.now()),enabled:this.enabled,dry:this.dry,daily:this.daily,threshold:this.threshold,state:this.gate.state,armed:this.gate.armed,note:this.note,last:this.last,remoteCount:this.remotes.length,sensor:this.sample?{motion:this.sample.motion,light:this.sample.light,ageMs:Math.round(this.now()-this.sample.at)}:null,sent:this.sent,nativeTrace:this.trace.slice(),lastUnknown:this.lastUnknown,reconnects:this.reconnects,waitingForRoot:this.rootGap!==null,sensorReconnects:this.sensorReconnects,waitingForSensor:this.sensorGap!==null,sensorRetries:this.sensorRetries,sensorReason:this.sensorReason,awaitingWake:this.awaitingWake!==null,wakeRootExtended:this.wakeRootExtended,wakeConfirmations:this.wakeConfirmations,waitingForRemote:this.remoteGap!==null,remoteReconnects:this.remoteReconnects,remoteRetries:this.remoteRetries,returnKeys:this.returnKeys,deepRecoveryPending:this.deepGapUntil!==null,returnPending:!!this.returnPlan};};
// Local, bounded, in-memory trace. Deduplicate steady states; keep the most
// recent unrecognized snapshot independently even if the remaining ring fills.
function boundedOutput(v){var q=String(v||'').trim();return q.length>2048?q.slice(0,2048)+' [truncated]':q;}
Recovery.prototype.deepAllowed=function(){return this.continuous&&this.saved&&this.saved.resumeNight&&this.saved.night.enabled&&!this.physicalPause&&this.history.current();};
Recovery.prototype.recordState=function(r,state){
 this.latestNative={state:photoState(r),at:this.now()};
 var prior=this.trace.length?this.trace[this.trace.length-1].state:null;
 if(this.deepAllowed()&&(state==='deep-transition'||(state==='unknown'&&interruptedArt(r)))&&(prior==='asleep'||prior==='deep'||prior==='deep-transition'||this.deepTransitionAt!==null)){
  if(this.deepTransitionAt===null)this.deepTransitionAt=this.now();
  if(this.now()-this.deepTransitionAt>45000)this.history.clear('Deep transition expired');
 }else if(state==='awake'||state==='other'||state==='unknown'||state==='deep-transition'){
  this.history.clear('Sleep checkpoint invalidated: '+state);this.deepTransitionAt=null;
 }else if(state==='deep'||state==='asleep')this.deepTransitionAt=null;
 if(!this.trace.length||this.trace[this.trace.length-1].state!==state)this.history.event('Native state: '+state);
 var sample={state:state,exit:r&&typeof r.exit_code==='number'?r.exit_code:null,timedOut:!!(r&&r.timed_out),stdout:boundedOutput(r&&r.stdout),stderr:boundedOutput(r&&r.stderr)};
 var previous=this.trace[this.trace.length-1],now=new Date().toISOString();
 if(previous&&previous.state===sample.state&&previous.exit===sample.exit&&previous.timedOut===sample.timedOut&&previous.stdout===sample.stdout&&previous.stderr===sample.stderr){
  previous.last=now;previous.count++;
  if(state==='unknown')this.lastUnknown=previous;
  return;
 }
 sample.first=now;sample.last=now;sample.count=1;this.trace.push(sample);
 if(this.trace.length>12)this.trace.shift();
 if(state==='unknown')this.lastUnknown=sample;
};
// Save intent only, never a previously armed gate or sleep state.
Recovery.prototype.save=function(config){
 if(this.file)atomic.write(fs,this.file,JSON.stringify(config||{enabled:false}),{mode:384});
 this.saved=config;this.storeError=null;
};
Recovery.prototype.clearSaved=function(){
 if(!this.saved&&!this.storeError)return;
 try{this.save(null);}catch(e){this.saved=null;this.storeError='Could not clear saved recovery; check storage before restarting Vetro';}
};
Recovery.prototype.stop=function(note,preserve){
 this.night.stop();this.deepGapUntil=null;this.deepTransitionAt=null;this.returnPlan=null;this.gen++;this.enabled=false;clearTimeout(this.timer);this.timer=null;this.closeSensor();this.sensorGap=null;this.closeRemotes();this.remoteGap=null;this.started=false;this.latestNative=null;this.awaitingWake=null;this.rootGap=null;this.gate=new Gate();this.continuous=false;this.physicalPause=false;
 if(!preserve){this.history.clear('Recovery disabled or stopped');this.clearSaved();}
 this.history.event('Recovery stopped: '+(note||'Disabled'));
 this.note=note||'Disabled';
};
Recovery.prototype.disableNight=function(){
 this.night.stop('Night mode disabled');this.deepGapUntil=null;this.history.clear('Night mode disabled');
 if(this.saved)this.save({enabled:true,threshold:this.saved.threshold,night:Object.assign({},this.saved.night,{enabled:false}),resumeNight:this.saved.resumeNight===true});return this.status();
};
// On service restart no observer history can be trusted. Poll read-only until
// native Art is visibly awake, then start with a completely new gate.
Recovery.prototype.resumeSaved=function(){
 var self=this;
 if(!this.saved||this.enabled||this.bootReading||!this.available()||!this.ready()||!this.permitted())return Promise.resolve();
 var config=this.saved,gen=this.gen;
 function current(){return self.saved===config&&self.gen===gen&&!self.enabled&&self.available()&&self.permitted();}
 this.bootReading=true;
 return Promise.resolve().then(function(){return self.execute(READ,12000,current);}).then(function(r){
  if(!current())return;
  var state=decode(r);
  if(self.resumeState!==state){self.resumeState=state;self.history.event('Startup native state: '+state);}
  if(state==='other'||state==='unknown')self.history.clear('Startup native state not confirmed Art: '+state);
  if(state==='awake'){self.history.clear('Native awake after restart');return self.start(config.threshold,false,true,config.night,true,true,config.resumeNight);}
  if(state==='asleep'&&config.night.enabled&&config.resumeNight&&self.history.eligible()&&self.history.consume()){
   return self.start(config.threshold,false,true,config.night,true,true,true,true);
  }
  self.note='Continuous recovery saved; waiting for native awake Art (no wake from unknown sleep)';
 }).catch(function(e){if(current())self.note='Waiting for native awake Art: '+e.message;}).finally(function(){self.bootReading=false;});
};
Recovery.prototype.power=function(event){
 if(!this.enabled||(event.action!=='down'&&event.action!=='repeat'))return;
 if(this.returnPlan&&event.code!==116){this.returnPlan=null;this.awaitingWake=null;this.history.event('Physical input cancelled Art return');}
 if(event.code!==116)return;
 this.deepGapUntil=null;this.returnPlan=null;
 this.history.clear('Physical power key invalidated sleep checkpoint');if(event.action==='down')this.history.event('Physical power key observed');
 this.gate.power(this.now());this.powerSerial++;
 if(this.continuous){
  // Never send keys after manual power until a new confirmed awake phase.
  this.physicalPause=true;this.physicalAway=this.gate.state==='other'||this.gate.state==='asleep'||this.gate.state==='standby'||this.gate.state==='deep'||this.gate.state==='deep-transition';this.night.clearDwell();this.awaitingWake=null;
  this.note='Physical power key: paused until a new native Art awake phase';return;
 }
 if(this.daily){this.stop('Physical power key: day trial stopped; start again while awake');return;}
 this.note='Physical power key: recovery blocked until awake again';
};
Recovery.prototype.remoteHealthy=function(){return this.remotes.length>0&&this.remotes.every(function(r){return r.status().policy.connected;});};
Recovery.prototype.closeRemotes=function(){
 ++this.remoteEpoch;
 var old=this.remotes;this.remotes=[];
 old.forEach(function(r){r.stop();});
};
Recovery.prototype.connectRemotes=function(gen,list){
 var self=this,devices=list.filter(function(d){return d.selectable;});
 if(!devices.length||devices.length>8)return Promise.reject(Error('Unexpected physical remote inventory'));
 this.closeRemotes();
 var epoch=this.remoteEpoch;
 function current(){return self.enabled&&self.gen===gen&&self.remoteEpoch===epoch;}
 self.nodes=devices.map(function(d){return d.node;}).sort().join('|');
 self.remotes=devices.map(function(){return self.makeBridge(function(e){if(current())self.power(e);},{onStop:function(lost){if(lost&&current())self.remoteLost();}});});
 return Promise.all(devices.map(function(d,i){return self.remotes[i].start(d.node,'observe',[],list);})).then(function(){
  if(!current()||!self.available()||!self.remoteHealthy())throw Error('Not all physical remote observers connected');
 });
};
// A remote gap removes all previous authority to wake from sleep. Reconnect
// only after seeing native awake Art, then confirm again with all observers.
Recovery.prototype.remoteLost=function(){
 if(!this.enabled)return;
 if(!this.daily||!this.started||!this.permitted())return this.stop('Physical remote observer lost; recovery stopped');
 if(this.remoteGap===null){
  this.history.event('Physical remote observation lost');this.remoteGap=this.now();this.remoteRetries=0;
  if(this.deepAllowed()&&(this.gate.state==='asleep'||this.gate.state==='deep'||this.deepTransitionAt!==null))this.deepGapUntil=this.now()+60000;
 }
 this.closeRemotes();this.closeSensor();this.sensorGap=this.now();this.sensorRetries=0;this.sensorRetryAt=this.now()+3000;
 this.gate=new Gate();this.latestNative=null;this.nextInventory=0;this.remoteRetryAt=this.now()+3000;
 this.note='Physical remote observer lost; blocked until native Art awake';
};
Recovery.prototype.remoteTick=function(){
 var self=this;
 if(!this.enabled||this.reading||this.remoteGap===null)return;
 if(!this.rootConnected()){
  if(this.rootGap===null)this.rootGap=this.now();
  this.note='Remote monitoring paused; waiting for root and native Art awake';this.schedule();return;
 }
 if(!this.available()||!this.ready()||this.now()<this.remoteRetryAt){this.schedule();return;}
 var gen=this.gen;function current(){return self.enabled&&self.gen===gen&&self.remoteGap!==null&&self.available();}
 this.reading=true;
 return self.execute(READ,12000,current).then(function(r){
  if(!current())return;
  var state=decode(r);self.recordState(r,state);
  if(self.physicalPause&&(state==='other'||state==='asleep'||state==='standby'||state==='deep'||state==='deep-transition'))self.physicalAway=true;
  if(self.rootGap!==null){self.rootGap=null;self.reconnects++;}
  // Expiry removes the pending acknowledgment without authorizing any key.
  if(self.awaitingWake!==null&&self.now()>self.awaitingWake){self.awaitingWake=null;self.returnPlan=null;}
  self.note='Remote monitoring paused; waiting for native Art awake';
  var deep=state==='deep'&&self.deepAllowed()&&self.deepGapUntil!==null&&self.now()<=self.deepGapUntil;
  var returning=!!(self.returnPlan&&self.awaitingWake!==null&&kodi(r));
  if(!deep&&self.deepGapUntil!==null&&(!self.deepAllowed()||self.now()>self.deepGapUntil)){self.deepGapUntil=null;self.history.clear('Deep remote reconnect window expired');}
  if(state!=='awake'&&!deep&&!returning)return;
  var serial=self.powerSerial;
  if(self.remoteRetries>=6)return self.stop('Remote recovery retry limit reached');
  self.remoteRetries++;
  return self.inventory().then(function(list){
   if(!current())throw Error('Remote recovery cancelled');
   return self.connectRemotes(gen,list);
  }).then(function(){
   if(!current()||!self.remoteHealthy())throw Error('Remote observation unavailable');
   var epoch=self.remoteEpoch;
   function observed(){return current()&&self.remoteHealthy()&&self.remoteEpoch===epoch;}
   return self.execute(READ,12000,observed).then(function(fresh){
    if(!observed())throw Error('Remote observation interrupted');
    var next=decode(fresh);self.recordState(fresh,next);
    if(deep&&next==='deep'&&self.deepAllowed()&&self.powerSerial===serial&&self.now()<=self.deepGapUntil){
     self.remoteGap=null;self.remoteRetries=0;self.remoteReconnects++;self.deepGapUntil=null;
     self.gate=new Gate();self.gate.state='deep';self.gate.armed=true;self.gate.history=['deep'];self.nextInventory=0;self.sensorRetryAt=self.now();self.history.event('Confirmed deep night sleep; passive observers restored');return;
    }
    if(returning&&self.returnPlan&&self.powerSerial===serial&&kodi(fresh)){
     self.remoteGap=null;self.remoteRetries=0;self.remoteReconnects++;self.nextInventory=0;self.sensorRetryAt=self.now();self.returnPlan.since=null;return;
    }
    if(next!=='awake'){self.remoteLost();return;}
    self.deepGapUntil=null;self.returnPlan=null;
    if(self.awaitingWake!==null){if(self.now()<=self.awaitingWake)self.wakeConfirmations++;self.awaitingWake=null;}
    self.remoteGap=null;self.remoteRetries=0;self.remoteReconnects++;
    self.gate=new Gate();self.gate.sample('awake',self.now(),false);
    self.nextInventory=0;self.sensorRetryAt=self.now();self.note='Remote observers restored; waiting to re-arm while awake';
   });
  });
 }).catch(function(e){
  if(self.enabled&&self.gen===gen&&self.remoteGap!==null)self.remoteLost();
 }).finally(function(){self.reading=false;if(self.enabled){if(self.remoteGap!==null)self.remoteRetryAt=self.now()+3000;self.schedule();}});
};
Recovery.prototype.sensorHealthy=function(){return this.socket&&!this.socket.destroyed&&this.sample&&this.now()-this.sample.at<=1500;};
Recovery.prototype.streamsHealthy=function(){return this.remoteHealthy()&&this.sensorHealthy();};
Recovery.prototype.closeSensor=function(){
 this.night.clearDwell();
 ++this.sensorEpoch;
 clearTimeout(this.connectTimer);this.connectTimer=null;
 var cancel=this.cancelConnect,socket=this.socket,server=this.server;
 this.cancelConnect=null;this.socket=null;this.server=null;this.sample=null;this.sensorConnecting=false;
 if(cancel)cancel();
 if(socket)socket.destroy();
 if(server){try{server.close();}catch(e){}}
};
Recovery.prototype.sensorLost=function(reason){
 if(!this.enabled)return;
 if(this.remoteGap!==null)return;
 if(!this.daily||!this.permitted()||!this.remoteHealthy())return this.stop(reason);
 this.closeSensor();
 if(this.sensorGap===null){this.sensorGap=this.now();this.sensorRetries=0;}
 this.sensorReason=reason;this.gate.waitSince=null;this.nextInventory=0;
 this.sensorRetryAt=this.now()+3000;this.note='Sensor stream unavailable; wake paused; remote observers retained';
};
Recovery.prototype.retrySensor=function(){
 var self=this;
 if(!this.enabled||this.sensorConnecting||this.sensorHealthy()||this.now()<this.sensorRetryAt||!this.available()||!this.remoteHealthy()||!this.ready())return;
 if(this.sensorRetries>=6)return this.stop('Sensor recovery retry limit reached');
 this.sensorRetries++;this.sensorConnecting=true;
 var gen=this.gen;
 var pending=this.listen(gen),epoch=this.sensorEpoch;
 pending.then(function(){
  if(!self.enabled||self.gen!==gen||self.sensorEpoch!==epoch)return;
  self.sensorConnecting=false;self.sensorReconnects++;self.nextInventory=0;
  self.note='Sensor connected; checking native state and remote inventory';
 },function(e){
  if(!self.enabled||self.gen!==gen||self.sensorEpoch!==epoch)return;
  if(e.fatalSensor)return self.stop(e.message);
  self.sensorLost(e.message);
 });
};
Recovery.prototype.healthy=function(){return this.available()&&this.streamsHealthy();};
// A root transport drop is not itself a gap in passive monitoring. Keep the
// existing authenticated streams, but never issue a command while root is down.
Recovery.prototype.pauseRoot=function(){
 if(!this.enabled)return;
 this.night.clearDwell();
 if(!this.permitted()||!this.remoteHealthy())return this.stop('Passive monitoring lost; recovery stopped');
 if(this.gate.attempted&&this.awaitingWake===null)return this.stop('Root lost during unconfirmed key dispatch; no retry');
 var pending=this.awaitingWake!==null;
 // Acknowledged command: permit one bounded extension of confirmation only.
 // No new power command until the native awake state has been observed.
 if(pending&&!this.wakeRootExtended){this.awaitingWake+=60000;this.wakeRootExtended=true;}
 if(this.rootGap===null){
  this.history.event('Root transport disconnected');this.rootGap=this.now();
  // Only previously confirmed, armed sleep can survive the transport gap.
  // A missed sleep entry or unrecognized state must be re-armed while awake.
  if(!pending&&((this.gate.state!=='asleep'&&!(this.gate.state==='deep'&&this.deepAllowed()))||!this.gate.armed))this.gate=new Gate();
 }
 this.latestNative=null;this.gate.waitSince=null;this.gate.awakeSince=null;this.nextInventory=0;
 this.note=pending?'Root disconnected after acknowledged wake; waiting for confirmation; no repeat key':'Root disconnected; passive monitoring continues; wake paused';
};
Recovery.prototype.eligible=function(){return !this.physicalPause&&this.healthy()&&this.remoteGap===null&&this.sensorGap===null&&this.rootGap===null&&this.sample.motion===1&&this.sample.light>=this.threshold;};
Recovery.prototype.start=function(threshold,dry,daily,night,continuous,restoring,resumeNight,restoringSleep){
 var self=this;
 if(!Number.isInteger(threshold)||threshold<0||threshold>100||typeof dry!=='boolean')return Promise.reject(Error('Expected raw light threshold 0–100 and dry-run boolean'));
 if(daily!==undefined&&typeof daily!=='boolean'||daily===true&&dry)return Promise.reject(Error('Invalid day trial mode'));
 if(continuous!==undefined&&typeof continuous!=='boolean'||continuous===true&&(daily!==true||dry))return Promise.reject(Error('Invalid continuous mode'));
 if(resumeNight!==undefined&&typeof resumeNight!=='boolean')return Promise.reject(Error('Expected optional restart recovery boolean'));
 if(restoringSleep&&(!restoring||!continuous||!resumeNight))return Promise.reject(Error('Invalid saved sleep recovery'));
 if(this.enabled||this.saved&&!restoring)return Promise.reject(Error('Stop the previous wake recovery first'));
 var config;try{config=nightModule.validate(night);}catch(e){return Promise.reject(e);}
 if(config.enabled&&(daily!==true||dry))return Promise.reject(Error('Night mode requires a confirmed day trial'));
 if(!this.available())return Promise.reject(Error('Root or passive remote monitoring unavailable; stop the Remapper listener/interception first'));
 this.night=new nightModule.Night(config);this.deepGapUntil=null;this.deepTransitionAt=null;this.returnPlan=null;this.returnKeys=0;this.enabled=true;this.threshold=threshold;this.dry=dry;this.daily=daily===true;this.continuous=continuous===true;this.physicalPause=false;this.physicalAway=false;this.awaitingWake=null;this.latestNative=null;this.gate=new Gate();this.sent=0;this.last=null;this.trace=[];this.lastUnknown=null;this.rootGap=null;this.reconnects=0;this.sensorGap=null;this.sensorRetries=0;this.sensorReconnects=0;this.sensorConnecting=false;this.sensorRetryAt=0;this.sensorReason=null;this.wakeRootExtended=false;this.wakeConfirmations=0;this.started=false;this.remoteGap=null;this.remoteReconnects=0;this.remoteRetries=0;this.remoteRetryAt=0;this.note='Starting passive listeners';this.until=this.continuous?Infinity:this.now()+(this.daily?12:2)*60*60*1000;var gen=++this.gen;
 function current(){return self.enabled&&self.gen===gen;}
 return this.execute(READ,12000,current).then(function(r){
  if(!current())throw Error('Wake trial stopped');
  var state=decode(r);self.recordState(r,state);
  if(state!==(restoringSleep?'asleep':'awake'))throw Error(restoringSleep?'Saved sleep no longer confirmed':'Start the trial while Art Mode is visibly awake');
  return self.inventory();
 }).then(function(list){
  if(!current()||!self.available())throw Error('Remote monitoring unavailable');
  return self.connectRemotes(gen,list);
 }).then(function(){
  if(!current()||!self.available()||!self.remotes.every(function(r){return r.status().policy.connected;}))throw Error('Not all physical remote observers connected');
  return self.listen(gen);
 }).then(function(){
  if(!current())throw Error('Wake trial stopped');
  if(!restoringSleep)return;
  var serial=self.powerSerial;
  return self.execute(READ,12000,function(){return current()&&self.healthy()&&!self.physicalPause&&self.powerSerial===serial;}).then(function(r){
   if(!current()||!self.healthy()||self.physicalPause||self.powerSerial!==serial||decode(r)!=='asleep')throw Error('Saved sleep restart verification failed');
   self.recordState(r,'asleep');self.gate=new Gate();self.gate.state='asleep';self.gate.armed=true;self.gate.history=['asleep'];self.gate.blockReason='';
   self.history.event('Saved automatic night sleep recovered with fresh sensors and remotes');
  });
 }).then(function(){
  if(!current())throw Error('Wake trial stopped');
  if(self.continuous&&!restoring)self.save({enabled:true,threshold:threshold,night:config,resumeNight:resumeNight===true});
  self.started=true;self.nextInventory=self.now()+15000;self.note=restoringSleep?'Recovered automatic night sleep; waiting for motion':'Waiting for sensors and confirmed awake Art';self.schedule();return self.status();
 }).catch(function(e){if(current())self.stop(e.message,!!restoringSleep);throw e;});
};
Recovery.prototype.listen=function(gen){
 var self=this,epoch=++this.sensorEpoch,token=crypto.randomBytes(24).toString('hex'),helper=path.join(__dirname,'..','native','SensorProbe.dll');
 function current(){return self.enabled&&self.gen===gen&&self.sensorEpoch===epoch;}
 return new Promise(function(resolve,reject){
  var done=false;function fail(e,fatal){if(!current())return;if(fatal)e.fatalSensor=true;if(!done){done=true;reject(e);}else if(fatal)self.stop(e.message);else self.sensorLost(e.message);}
  self.cancelConnect=function(){if(!done){done=true;reject(Error('Wake trial stopped'));}};
  self.server=net.createServer(function(s){
   if(!current()||self.socket){s.destroy();return;}
   self.socket=s;var buffer='',authed=false;s.setEncoding('utf8');
   s.on('error',function(){fail(Error('Sensor stream error'));});s.on('close',function(){fail(Error('Sensor stream closed'));});
   s.on('data',function(chunk){
    if(!current())return;
    buffer+=chunk;if(buffer.length>8192)return fail(Error('Sensor stream frame too large'),true);
    var i;while((i=buffer.indexOf('\n'))>=0){
     var line=buffer.slice(0,i).trim();buffer=buffer.slice(i+1);
     if(!authed){if(line!==token)return fail(Error('Sensor stream authentication failed'),true);authed=true;continue;}
     try{var d=JSON.parse(line);
      if(![0,1].includes(d.motion)||!Number.isFinite(d.light)||d.light<0||!Number.isFinite(d.motionAge)||!Number.isFinite(d.lightAge)||d.motionAge<0||d.lightAge<0)throw Error('Invalid sensor data');
      if(d.motionAge>1500||d.lightAge>1500)return fail(Error('Sensor data stale'));
      self.sample={motion:d.motion,light:d.light,at:self.now()};self.night.light(d.light);
      if(!done){done=true;self.cancelConnect=null;clearTimeout(self.connectTimer);resolve();}
     }catch(e){return fail(e,true);}
    }
   });
  });
  self.server.on('error',fail);self.connectTimer=setTimeout(function(){fail(Error('Dual sensor stream did not start'));},15000);
  self.server.listen(0,'127.0.0.1',function(){
   if(!current())return;
   var command='DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0 nohup '+dotnet.command()+' '+quote(helper)+' stream '+self.server.address().port+' '+token+' '+(self.daily?43200:7200)+' </dev/null >/dev/null 2>&1 &';
   self.execute(command,5000,current).then(function(r){if(!r||r.exit_code!==0||r.timed_out)fail(Error('Dual sensor helper failed to launch'));},fail);
  });
 });
};
Recovery.prototype.schedule=function(){var self=this;clearTimeout(this.timer);if(this.enabled){this.timer=setTimeout(function(){self.tick();},750);if(this.timer.unref)this.timer.unref();}};
// Only a confirmed awake display closes the previous wake cycle. No retries.
Recovery.prototype.finishWakeAttempt=function(x){
 if(!x||x.exit_code!==0||x.timed_out)return this.stop('Wake skipped or command failed; trial ended');
 this.sent++;this.history.event('Guarded wake acknowledged');
 if(!this.daily)return this.stop('One guarded power key sent; trial ended');
 if(!this.continuous&&this.sent>=24)return this.stop('24-key day trial limit reached');
 this.awaitingWake=this.now()+30000;this.wakeRootExtended=false;this.note='One guarded power key sent; waiting for confirmed Art wake';
};
Recovery.prototype.checkAwaiting=function(state){
 if(this.awaitingWake===null)return false;
 if(this.now()>this.awaitingWake){this.stop('Art wake not confirmed before deadline; day trial stopped');return true;}
 if(state==='awake'){this.returnPlan=null;this.awaitingWake=null;this.wakeConfirmations++;this.gate=new Gate();this.gate.sample('awake',this.now(),false);this.note='Art wake confirmed; waiting to re-arm';return true;}
 this.note='Waiting for confirmed Art wake; no repeat key';return true;
};
Recovery.prototype.tick=function(){
 var self=this;if(!this.enabled||this.reading)return;
 if(this.now()>=this.until)return this.stop(this.daily?'Twelve-hour day trial ended':'Two-hour trial ended');
 if(!this.permitted())return this.stop('Remote monitoring unavailable; recovery stopped');
 if(this.remoteGap!==null)return this.remoteTick();
 if(!this.remoteHealthy()){this.remoteLost();if(this.enabled)this.schedule();return;}
 if(!this.sensorHealthy()&&!this.sensorConnecting&&(this.sensorGap===null||this.socket||this.server))this.sensorLost('Sensor data unavailable');
 if(!this.enabled)return;
 if(this.awaitingWake!==null&&this.now()>this.awaitingWake)return this.stop('Art wake not confirmed before deadline; day trial stopped');
 if(!this.rootConnected()){this.pauseRoot();this.schedule();return;}
 if(!this.available())return this.stop('Root or passive monitoring unavailable; recovery stopped');
 if(!this.ready()){this.gate.waitSince=null;this.schedule();return;}
 if(this.sensorGap!==null)this.retrySensor();
 var gen=this.gen;function live(){return self.enabled&&self.gen===gen&&self.remoteGap===null&&self.available()&&self.remoteHealthy();}
 this.reading=true;var epoch=this.sensorEpoch,verify=this.rootGap!==null||this.now()>=this.nextInventory,dispatching=false;
 return Promise.resolve().then(function(){
  if(!verify)return;
  return self.inventory().then(function(list){if(list.filter(function(d){return d.selectable;}).map(function(d){return d.node;}).sort().join('|')!==self.nodes)throw Error('Physical remote inventory changed');self.nextInventory=self.now()+15000;});
 }).then(function(){if(!live())throw Error('Monitoring unavailable');return self.execute(READ,12000,live);}).then(function(r){
  if(!live())throw Error('Monitoring unavailable');
  var state=decode(r);self.recordState(r,state);
  if(self.physicalPause&&(state==='other'||state==='asleep'||state==='standby'||state==='deep'||state==='deep-transition'))self.physicalAway=true;
  if(self.rootGap!==null){self.history.event('Root transport restored');self.rootGap=null;self.reconnects++;self.gate.waitSince=null;}
  if(self.sensorGap!==null&&verify&&self.sensorEpoch===epoch&&self.sensorHealthy()&&!self.sensorConnecting){self.sensorGap=null;self.sensorRetries=0;self.gate.waitSince=null;}
  if(self.awaitingWake!==null&&self.returnPlan&&!self.returnPlan.sent){
   var plan=self.returnPlan;
   if(kodi(r)&&self.now()<=self.awaitingWake&&!self.physicalPause&&self.powerSerial===plan.serial){
    if(plan.since===null)plan.since=self.now();
    if(self.now()-plan.since>=5000&&self.remoteHealthy()){
     plan.sent=true;self.history.event('Confirmed HDMI1 return attempt after deep wake');
     return self.execute(RETURN_GUARD,12000,function(){return live()&&self.returnPlan===plan&&self.powerSerial===plan.serial&&!self.physicalPause&&self.now()<=self.awaitingWake;}).then(function(x){
      if(!self.enabled||self.gen!==gen||self.returnPlan!==plan)return;
      if(!x||x.exit_code!==0||x.timed_out)return self.stop('Art return refused or uncertain; no retry');
      self.returnKeys++;self.awaitingWake=self.now()+30000;self.history.event('Art return acknowledged');
     },function(){if(self.enabled&&self.gen===gen&&self.returnPlan===plan)self.stop('Art return uncertain; no retry');});
    }
   }else plan.since=null;
  }
  if(self.checkAwaiting(state)){self.night.clearDwell();return;}
  if((state==='deep'||state==='deep-transition')&&!self.deepAllowed()){self.gate=new Gate();self.note='Deep sleep without confirmed automatic night checkpoint; wake blocked';return;}
  if(state==='unknown'&&self.deepAllowed()&&self.deepTransitionAt!==null&&interruptedArt(r)){self.gate.waitSince=null;self.note='Automatic night sleep transition; waiting for native state';return;}
  if(self.physicalPause&&self.physicalAway&&state==='awake'&&self.gate.needAway){self.gate=new Gate();}
  var eligible=self.eligible(),wake=self.gate.sample(state,self.now(),eligible);
  if(self.physicalPause&&state==='awake'&&self.gate.armed&&self.physicalAway)self.physicalPause=false;
  self.note=(state==='asleep'||state==='deep')?(self.gate.armed?(eligible?'Waiting for native wake':'Sleeping; no eligible motion/light'):'Sleeping; wake blocked ('+self.gate.blockReason+')'):(state==='awake'?(self.gate.armed?'Armed; Art awake':'Waiting to arm'):(state==='standby'?'Native Art standby transition; waiting':(state==='transition'?'Native Art transition; waiting':'Not confirmed Art Mode')));
  if(self.physicalPause)self.note='Physical power key: paused until a new native Art awake phase';
  if(!self.gate.armed&&self.gate.history.length)self.note+=' · path: '+self.gate.history.join(' > ');
  if(!self.gate.armed&&self.lastUnknown)self.note+=' · Native diagnostic captured; read /art-wake';
  if(!wake){
   if(self.sensorGap!==null)self.note+=' · Sensor reconnect pending';
   var n=self.night,light=self.sample?self.sample.light:null;
   if(state==='asleep'&&n.pending&&self.continuous&&self.saved&&self.gate.armed&&!self.physicalPause&&self.healthy()&&self.rootGap===null&&self.sensorGap===null){
    if(self.saved.resumeNight){if(!self.history.mark())self.history.event('Night sleep confirmed; checkpoint not available');}
    else self.history.event('Night sleep confirmed; restart recovery disabled');
   }
   function nightReady(){return !self.physicalPause&&self.daily&&!self.dry&&self.permitted()&&self.now()<self.until&&live()&&self.healthy()&&self.gate.armed&&self.rootGap===null&&self.sensorGap===null&&self.awaitingWake===null;}
   if(n.observe(state==='deep'?'asleep':state,self.now(),light,nightReady())){
    self.history.event('Darkness delay complete; native night sleep requested');
    var power=self.gate.lastPower,lightEpoch=n.lightEpoch;
    function sleepGuard(){return self.night===n&&n.config.enabled&&nightReady()&&self.gate.state==='awake'&&self.gate.lastPower===power&&n.lightEpoch===lightEpoch&&self.sample.light<=n.config.threshold;}
    return Promise.resolve().then(function(){return self.execute(nightModule.SLEEP,12000,sleepGuard);}).then(function(x){
     if(self.enabled&&self.gen===gen&&self.night===n){n.finish(x,self.now());self.history.event(n.note);if(!n.config.enabled&&self.saved)self.disableNight();}
    },function(){if(self.enabled&&self.gen===gen&&self.night===n){n.finish(null,self.now());if(self.saved)self.disableNight();}});
   }
   return;
  }
  var deepWake=state==='deep';
  if(deepWake&&!self.deepAllowed()){self.gate=new Gate();return;}
  var consumed=self.history.clear('Wake attempt consumed sleep checkpoint');if(deepWake&&!consumed)return self.stop('Deep wake checkpoint could not be consumed; no key');self.history.event(deepWake?'Guarded deep night wake attempt':'Guarded wake attempt');
  self.last=new Date().toISOString();
  if(self.dry){self.note='Dry run: would wake now';return self.stop('Dry run confirmed: would wake (no key sent)');}
  // One attempt per confirmed sleep cycle. No retry; day mode requires a confirmed awake interval.
  var lastPower=self.gate.lastPower,serial=self.powerSerial;dispatching=true;
  if(deepWake)self.returnPlan={serial:serial,since:null,sent:false};
  return self.execute(deepWake?DEEP_GUARD:GUARD,12000,function(){return live()&&self.healthy()&&self.eligible()&&self.gate.attempted&&self.gate.state===state&&self.gate.lastPower===lastPower;}).then(function(x){
   if(!self.enabled||self.gen!==gen)return;
   if(self.continuous&&self.powerSerial!==serial)return self.stop('Physical power during wake dispatch; no retry');
   self.finishWakeAttempt(x);
  });
 }).catch(function(e){
  if(self.enabled&&self.gen===gen){
   if(!dispatching&&self.remoteGap!==null){/* Keep wake blocked; remoteTick will require fresh awake Art. */}
   else if(!dispatching&&(!self.rootConnected()||String(e.message).toLowerCase()==='root agent disconnected'))self.pauseRoot();
   else self.stop(e.message);
  }
 }).finally(function(){self.reading=false;if(self.enabled&&self.gen===gen)self.schedule();});
};
module.exports={History:History,Recovery:Recovery,Gate:Gate,decode:decode,photoState:photoState,READ:READ,GUARD:GUARD,DEEP_GUARD:DEEP_GUARD,RETURN_GUARD:RETURN_GUARD};
