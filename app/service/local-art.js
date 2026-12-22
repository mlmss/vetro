'use strict';
// Experimental local Frame control. No Samsung account, cloud, shell or sensor writes.
var fs=require('fs'),tls=require('tls'),crypto=require('crypto'),os=require('os'),net=require('net');
var atomic=require('./atomic-file.js'), remote=require('./samsung-remote.js');
var MAX=1024*1024, CATEGORY='MY-C0002', WINDOW=10000, REQUEST_TIMEOUT=20000;
// Use only addresses actually assigned to this TV; never take a remote host from a request.
function localHost(hint,interfaces){
    if(!interfaces){try{interfaces=os.networkInterfaces();}catch(e){interfaces={};}}var all=[];
    Object.keys(interfaces).forEach(function(k){(interfaces[k]||[]).forEach(function(a){if(a&&!a.internal&&net.isIP(a.address)===4&&a.address.indexOf('169.254.')!==0&&a.address.indexOf('127.')!==0)all.push({address:a.address,name:k});});});
    hint=String(hint||'').replace(/^::ffff:/,'');
    if(all.some(function(a){return a.address===hint;}))return hint;
    all.sort(function(a,b){function rank(n){return /^(eth|en)/i.test(n)?0:/^(wlan|wl)/i.test(n)?1:2;}return rank(a.name)-rank(b.name);});
    return all.length?all[0].address:'127.0.0.1';
}
function maskedControl(op,body){var mask=crypto.randomBytes(4),p=Buffer.alloc(6+body.length);p[0]=0x80|op;p[1]=0x80|body.length;mask.copy(p,2);for(var i=0;i<body.length;i++)p[6+i]=body[i]^mask[i%4];return p;}
function own(id){return typeof id==='string'&&/^MY[-_]F[0-9]{1,12}$/.test(id);}
function config(p){if(!p||typeof p.enabled!=='boolean'||(p.enabled&&!own(p.photo))||(p.photo&&!own(p.photo)))throw Error('Choose a personal photo');return {enabled:p.enabled,photo:p.photo||''};}
function parse(s){return typeof s==='string'?JSON.parse(s):s;}
function photos(d){var a=parse(d.content_list);if(!Array.isArray(a))throw Error('Invalid photo list');return a.filter(function(p){return p&&own(p.content_id)&&p.category_id===CATEGORY;}).slice(0,500).map(function(p){return {id:p.content_id,width:p.width,height:p.height,matte:String(p.matte_id||'').slice(0,80)};});}
var TIMER_VALUES=['off','5','15','30','60','120','180','240'];
function timerValue(v){return typeof v==='string'&&TIMER_VALUES.indexOf(v)>=0;}
function timerValues(v){
    try{var a=parse(v);if(!Array.isArray(a))return [];return TIMER_VALUES.filter(function(x){return a.some(function(y){return String(y)===x;});});}catch(e){return [];}
}
function settings(d){var a=parse(d.data);if(!Array.isArray(a))throw Error('Invalid settings');return a.filter(function(p){return p&&['brightness','color_temperature','motion_sensitivity','motion_timer','brightness_sensor_setting','night_mode'].indexOf(p.item)>=0;}).map(function(p){var r={item:p.item,value:String(p.value).slice(0,80)};if(p.item==='motion_timer')r.valid_values=timerValues(p.valid_values);return r;});}
function motionTimer(rows){var a=rows.filter(function(r){return r.item==='motion_timer';});if(a.length!==1||!timerValue(a[0].value)||!a[0].valid_values.length)return null;return a[0];}
// A fresh ON -> shown Samsung image, once, within 10 seconds. No action on connect,
// status reads, standby, an already personal image or repeated/default-only events.
function Gate(){this.until=0;this.mode='unknown';}
Gate.prototype.event=function(d,now){
    if(d.event==='art_mode_changed'){if(d.status==='on'&&this.mode!=='on')this.until=now+WINDOW;else if(d.status!=='on')this.until=0;this.mode=d.status;return false;}
    if(d.event==='go_to_standby'||d.event==='wakeup'){this.until=0;this.mode='on';return false;}
    if(d.event!=='image_selected')return false;
    var eligible=!!this.until&&now<=this.until&&d.is_shown==='Yes'&&typeof d.content_id==='string'&&/^SAM[-_]/.test(d.content_id);
    this.until=0;return eligible;
};
// The TV supplies a new host identifier per channel; do not persist or expose it.
function hostClient(data){
    if(!data||typeof data.id!=='string'||!Array.isArray(data.clients))return {id:null,reason:'invalid-connect'};
    var hosts=data.clients.filter(function(c){return c&&c.isHost===true;});
    var selfHost=hosts.some(function(c){return c.id===data.id;});
    var others=hosts.filter(function(c){return c.id!==data.id;});
    if(others.length!==1)return {id:null,reason:others.length?(selfHost?'ambiguous-after-self-filter':'ambiguous'):(selfHost?'self':'missing')};
    var id=others[0].id;
    if(typeof id!=='string'||!/^[a-zA-Z0-9._:-]{1,128}$/.test(id))return {id:null,reason:'invalid-id'};
    return {id:id,reason:selfHost?'found-after-self-filter':'found'};
}
function Channel(onEvent,onClose,opts){
    opts=opts||{};this.host=localHost(opts.hint);this.port=Number(opts.port)||8199;this.trace=[];this.hostId=null;
    var self=this;this.event=onEvent||function(){};this.onClose=onClose||function(){};
    this.buf=Buffer.alloc(0);this.parts=[];this.partBytes=0;this.closed=false;this.upgraded=false;this.ready=false;this.pending=null;
    this.key=crypto.randomBytes(16).toString('base64');
    this.wait=new Promise(function(ok,no){self.openOK=ok;self.openNO=no;});
    this.timer=setTimeout(function(){self.close(Error('Art channel not ready'+self.diagnostic()));},18000);
    // Samsung's self-signed certificate is accepted ONLY on an assigned TV address.
    this.socket=tls.connect({host:this.host,port:8002,rejectUnauthorized:false},function(){
        self.socket.write('GET /api/v2/channels/com.samsung.art-app?name='+encodeURIComponent(Buffer.from('Vetro Art Probe').toString('base64'))+' HTTP/1.1\r\nHost: '+self.host+':8002\r\nOrigin: http://'+self.host+':'+self.port+'\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: '+self.key+'\r\n\r\n');
    });
    this.socket.on('data',function(b){try{self.receive(b);}catch(e){self.close(e);}});
    this.socket.on('error',function(e){self.close(e);});
    this.socket.on('close',function(){self.close(Error('Art channel closed'));});
}
Channel.prototype.record=function(e){if(typeof e==='string'&&/^[a-zA-Z0-9._: -]{1,100}$/.test(e)){this.trace.push(e);if(this.trace.length>12)this.trace.shift();}};
Channel.prototype.diagnostic=function(){return ' ['+(this.host==='127.0.0.1'?'loopback':'own LAN')+'; '+(this.trace.join(', ')||'no events')+']';};
Channel.prototype.close=function(e){
    if(this.closed)return;this.closed=true;clearTimeout(this.timer);clearTimeout(this.readyTimer);
    var error=e||Error('Art channel stopped');
    if(!this.ready)this.openNO(error);
    if(this.pending){clearTimeout(this.pending.timer);this.pending.no(error);this.pending=null;}
    if(this.upgraded&&!this.socket.destroyed){
        try{var s=this.socket;s.end(maskedControl(8,Buffer.from([3,232])));var t=setTimeout(function(){s.destroy();},1500);if(t.unref)t.unref();}catch(x){this.socket.destroy();}
    }else this.socket.destroy();this.onClose(error);
};
Channel.prototype.receive=function(b){
    if(this.closed)return;this.buf=Buffer.concat([this.buf,b]);if(this.buf.length>MAX)throw Error('Art response too large');
    if(!this.upgraded){
        var end=this.buf.indexOf('\r\n\r\n');if(end<0){if(this.buf.length>16384)throw Error('Invalid handshake');return;}
        var h=this.buf.slice(0,end).toString('latin1'),want=crypto.createHash('sha1').update(this.key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        var got=/^Sec-WebSocket-Accept:\s*([^\r\n]+)$/im.exec(h);
        if(!/^HTTP\/1\.1 101\b/.test(h)||!got||got[1].trim()!==want)throw Error('Art websocket upgrade refused');
        this.upgraded=true;this.buf=this.buf.slice(end+4);
    }
    while(this.buf.length>=2){
        var x=this.buf,n=x[1]&127,off=2,fin=!!(x[0]&128),op=x[0]&15;
        if(x[0]&112||x[1]&128)throw Error('Invalid art websocket frame');
        if(n===126){if(x.length<4)return;n=x.readUInt16BE(2);off=4;}
        else if(n===127){if(x.length<10)return;if(x.readUInt32BE(2)!==0)throw Error('Art response too large');n=x.readUInt32BE(6);off=10;}
        if(n>MAX)throw Error('Art response too large');if(x.length<off+n)return;
        var body=x.slice(off,off+n);this.buf=x.slice(off+n);
        if(op===8){this.close(Error('Art channel closed'));return;}
        if(op===9){if(!fin||n>125)throw Error('Invalid ping');this.socket.write(maskedControl(10,body));continue;}
        if(op===10)continue;
        if(op===1){if(this.parts.length)throw Error('Unexpected text fragment');}
        else if(op!==0||!this.parts.length)throw Error('Unsupported art frame');
        this.parts.push(body);this.partBytes+=body.length;if(this.partBytes>MAX)throw Error('Art response too large');
        if(fin){var text=Buffer.concat(this.parts).toString('utf8');this.parts=[];this.partBytes=0;this.message(JSON.parse(text));}
    }
};
function shownEvent(d,id){return !!(d&&own(id)&&d.event==='image_selected'&&d.content_id===id&&d.is_shown==='Yes'&&!d.error);}
Channel.prototype.message=function(m){
    var self=this;if(this.trace)this.record(m.event);
    if(m.event==='ms.channel.connect'){
        var h=hostClient(m.data);this.hostId=h.id;this.record('host:'+h.reason);return;
    }
    if(m.event==='ms.channel.clientDisconnect'){
        var d0=m.data||{},left=d0.id||(d0.client&&d0.client.id);
        if(this.hostId&&left===this.hostId){this.hostId=null;this.close(Error('Art host disconnected'+this.diagnostic()));return;}
    }
    if(m.event==='ms.channel.ready'&&!this.ready&&!this.readyTimer){this.readyTimer=setTimeout(function(){if(self.closed)return;if(!self.hostId){self.close(Error('No distinct Art host'+self.diagnostic()));return;}self.ready=true;clearTimeout(self.timer);self.openOK();},2000);return;}
    if(m.event==='ms.channel.unauthorized'||m.event==='ms.channel.timeOut'){this.close(Error('Art channel denied'));return;}
    if(m.event!=='d2d_service_message')return;
    var d=parse(m.data);if(!d||typeof d!=='object')return;
    var p=this.pending,match=false;
    if(p){try{var r=parse(d.request_id);match=r&&typeof r==='object'?r.id===p.id:d.request_id===p.id;}catch(e){match=d.request_id===p.id;}}
    // image_selected is often an asynchronous broadcast without request_id.
    // Accept only exact post-dispatch personal photo IDs and is_shown=Yes.
    var selectionEvent=!!(p&&p.name==='select_image'&&shownEvent(d,p.photo));
    if(this.trace)this.record('reply:'+String(d.event||'unknown')+':'+(match?'matched':selectionEvent?'selection-event':'unmatched'));
    if(p&&(match||selectionEvent)){clearTimeout(p.timer);this.pending=null;if(d.event==='error'||d.error)p.no(Error('Art request refused'));else p.ok(d);}
    this.event(d);
};
Channel.prototype.request=function(name,params){
    var self=this;return this.wait.then(function(){
        if(self.closed||self.pending)throw Error('Art channel busy or closed');
        if(!self.hostId)throw Error('No distinct Art host'+self.diagnostic());
        return new Promise(function(ok,no){
            var id='vetro-'+crypto.randomBytes(12).toString('hex'),data=Object.assign({request:name},params||{},{id:id});
            self.record('sent:'+name);var timer=setTimeout(function(){self.pending=null;no(Error('Art request timed out: '+name+self.diagnostic()));},REQUEST_TIMEOUT);
            self.pending={id:id,name:name,photo:name==='select_image'&&params?params.content_id:null,ok:ok,no:no,timer:timer};
            try{self.socket.write(remote.encodeFrame(JSON.stringify({method:'ms.channel.emit',params:{event:'art_app_request',to:self.hostId,data:JSON.stringify(data)}})));}catch(e){clearTimeout(timer);self.pending=null;no(e);}
        });
    });
};
function select(c,id){if(!own(id))return Promise.reject(Error('Only personal photos can be selected'));return c.request('select_image',{content_id:id,category_id:CATEGORY,show:true});}
// Only read native state. An Art API connection is opened on demand,
// never to detect or produce a wakeup.
var FRONT='memory/appfw/current_fullscreen_appid',SOURCE='memory/system/source_type',POWER='memory/pm/state';
var NATIVE_READ=[FRONT,SOURCE,POWER].map(function(k){return '/usr/bin/buxton2ctl get memory '+k+' || exit 1';}).join('; ');
function nativeState(text){
    var v={};String(text||'').split('\n').forEach(function(line){
        var m=/^\[memory\] (\S+) = (?:String|Int32): (.*)$/.exec(line.trim());if(m)v[m[1]]=m[2];
    });
    if(!v[FRONT]||v[SOURCE]===undefined||v[POWER]===undefined)return 'unknown';
    if(v[FRONT]==='org.tizen.art-app'&&v[SOURCE]==='-1'){
        if(v[POWER]==='1')return 'art-awake';
        if(/^[345]$/.test(v[POWER]))return 'art-asleep';
        return 'unknown';
    }
    return v[POWER]==='1'&&v[FRONT]!=='org.tizen.art-app'?'other':'unknown';
}
function monotonic(){var t=process.hrtime();return t[0]*1000+t[1]/1e6;}
function Controller(opts){
    opts=opts||{};var self=this;this.file=opts.file||'/opt/usr/home/owner/share/vetro-local-art.json';this.timerBackupFile=opts.timerBackupFile||this.file+'.motion-timer-backup.json';this.make=opts.make||function(e,c){return new Channel(e,c,{hint:self.hint,port:self.port});};
    this.readNative=opts.readNative||function(){return Promise.reject(Error('Native power status unavailable'));};
    this.ready=opts.ready||function(){return true;};this.rootConnected=opts.rootConnected||function(){return true;};this.now=opts.now||monotonic;this.delay=opts.delay||function(ms){return new Promise(function(ok){setTimeout(ok,ms);});};
    this.saved={enabled:false,photo:''};this.note='Disabled';this.connected=false;this.active=false;this.busy=false;this.last=null;this.native='unknown';this.stable=null;this.events=[];this.gen=0;this.transition=null;this.operation=null;
    try{this.saved=config(JSON.parse(fs.readFileSync(this.file,'utf8')));}catch(e){if(e.code!=='ENOENT')this.note='Saved configuration unreadable; disabled';}
}
Controller.prototype.setAddress=function(hint,port){this.hint=hint;this.port=port;};
Controller.prototype.log=function(event){this.events.push({time:new Date().toISOString(),event:event});if(this.events.length>24)this.events.shift();};
Controller.prototype.status=function(){return {enabled:this.saved.enabled,photo:this.saved.photo,connected:this.connected,note:this.note,last:this.last,native:this.native,events:this.events.slice()};};
Controller.prototype.start=function(){this.active=true;this.schedule(0);};
Controller.prototype.stop=function(){this.active=false;this.gen++;clearTimeout(this.timer);this.timer=null;this.transition=null;this.native='unknown';this.stable=null;this.cancel();};
Controller.prototype.cancel=function(){var op=this.operation;if(op){op.cancelled=true;if(op.channel)op.channel.close();}this.connected=false;};
Controller.prototype.schedule=function(ms){var self=this;clearTimeout(this.timer);if(!this.active||(!this.saved.enabled&&!this.busy))return;this.timer=setTimeout(function(){self.timer=null;self.tick();},ms);if(this.timer.unref)this.timer.unref();};
Controller.prototype.save=function(p){
    var next=config(p);atomic.write(fs,this.file,JSON.stringify(next),{mode:384});this.stop();this.saved=next;this.note=next.enabled?'Waiting for native Art Mode transition':'Disabled';this.start();return this.status();
};
Controller.prototype.tick=function(){
    var self=this,gen=this.gen;if(!this.active||(!this.saved.enabled&&!this.busy)||this.sampling)return Promise.resolve();
    if(!this.rootConnected()){this.native='unknown';this.stable=null;this.transition=null;this.cancel();this.schedule(2500);return Promise.resolve();}
    if(!this.ready()){this.schedule(1000);return Promise.resolve();}
    this.sampling=true;
    return Promise.resolve().then(function(){return self.readNative(function(){return self.active&&self.gen===gen;});}).then(function(s){
        if(!self.active||self.gen!==gen)return;
        var prev=self.native,previousStable=self.stable;self.native=s;
        if(s!=='unknown')self.stable={state:s,at:self.now()};
        else if(self.stable&&self.now()-self.stable.at>10000)self.stable=null;
        if(prev!==s)self.log('Native state: '+s);
        if(s!=='art-awake'){
            self.transition=null;if(self.busy)self.cancel();
            if(prev!==s&&self.saved.enabled)self.note=s==='art-asleep'?'Native Art standby; no Art connection':'Waiting for native Art Mode transition';
            return;
        }
        var from=prev==='unknown'&&previousStable&&self.now()-previousStable.at<=10000?previousStable.state:prev;
        if(self.saved.enabled&&(from==='art-asleep'||from==='other')){
            self.transition={due:self.now()+1500,expires:self.now()+15000};self.log(from==='art-asleep'?'Native Art wake detected':'Native Art entry detected');
            self.note='Waiting for Art display to settle';
        }
        if(!self.transition)return;
        if(self.now()>self.transition.expires){self.transition=null;self.note='Art transition expired';return;}
        if(!self.busy&&self.now()>=self.transition.due){
            self.transition=null;self.restore().catch(function(){});
        }
    }).catch(function(e){if(self.gen===gen){self.native='unknown';self.stable=null;self.transition=null;self.cancel();if(self.saved.enabled)self.note='Native state unavailable; no Art writes';self.log('Native state read failed');}})
      .finally(function(){self.sampling=false;if(self.active&&(self.saved.enabled||self.busy))self.schedule(self.transition?500:2500);});
};
Controller.prototype.run=function(fn){
    var self=this;if(this.busy)return Promise.reject(Error('Art operation already in progress'));
    var op={cancelled:false,channel:null};this.busy=true;this.operation=op;
    function live(){return !op.cancelled&&self.operation===op;}
    function awake(){
        if(!live())return Promise.reject(Error('Art operation cancelled'));
        return Promise.resolve().then(function(){return self.readNative(live);}).then(function(s){if(!live()||s!=='art-awake')throw Error('Art screen is not confirmed awake');});
    }
    function request(name,params){return awake().then(function(){
        if(!live())throw Error('Art operation cancelled');
        if(name==='select_image')op.selection={id:params.content_id,shown:false};
        return op.channel.request(name,params);
    });}
    request.proof=function(id){return !!(live()&&op.selection&&op.selection.id===id&&op.selection.shown);};
    function finish(){if(op.channel)op.channel.close();if(self.operation===op){self.operation=null;self.connected=false;self.busy=false;if(self.active&&self.saved.enabled)self.schedule(0);}}
    if(this.active&&!this.timer&&!this.sampling)this.schedule(2500);
    return awake().then(function(){
        if(!live())throw Error('Art operation cancelled');
        op.channel=self.make(function(d){
            if(!live())return;
            if(d.event==='go_to_standby'){self.log('Art event: go_to_standby');self.cancel();return;}
            if(d.event==='art_mode_changed')self.log('Art event: mode '+(d.status==='on'?'on':d.status==='off'?'off':'unknown'));
            if(d.event==='wakeup')self.log('Art event: wakeup');
            if(d.event==='image_selected'){
                if(op.selection){
                    if(shownEvent(d,op.selection.id))op.selection.shown=true;
                    else if(d.is_shown==='Yes'||d.content_id===op.selection.id)op.selection.shown=false;
                }
                var kind=op.selection&&d.content_id===op.selection.id?'requested photo':own(d.content_id)?'other personal photo':/^SAM[-_]/.test(String(d.content_id||''))?'Samsung':'other';
                self.log('Art event: '+kind+(d.is_shown==='Yes'?' reported shown':' not confirmed shown'));
            }
        });
        return op.channel.wait;
    }).then(function(){
        if(!live())throw Error('Art operation cancelled');self.connected=true;return fn(request);
    }).then(function(d){finish();return d;},function(e){finish();throw e;});
};
function current(request){return request('get_current_artwork').then(function(d){return String(d.content_id||'');});}
function selectVerified(request,id,delay){
    if(!own(id))return Promise.reject(Error('Only personal photos can be selected'));
    var acknowledged=true;
    function eventProof(){return typeof request.proof==='function'&&request.proof(id);}
    function result(method){return {ok:true,acknowledged:acknowledged,verification:method};}
    return request('select_image',{content_id:id,category_id:CATEGORY,show:true}).catch(function(e){
        // A timeout does not prove selection failed. Never resend; verify only.
        if(!/Art request timed out: select_image/.test(e.message))throw e;acknowledged=false;
    }).then(function(){return delay(1000);}).then(function(){
        // If a later shown event replaced the photo during the settle interval,
        // the tracked proof will be false and we fall back to current_artwork.
        if(eventProof())return result('image_selected');
        return current(request).then(function(shown){
            if(eventProof())return result('image_selected');
            if(shown===id)return result('current_artwork');
            return delay(1000).then(function(){
                if(eventProof())return result('image_selected');
                return current(request).then(function(second){
                    if(eventProof())return result('image_selected');
                    if(second!==id)throw Error('Selected photo not confirmed by Art API');
                    return result('current_artwork');
                });
            });
        });
    });
}
Controller.prototype.restore=function(){
    var self=this,gen=this.gen,id=this.saved.photo;
    this.note='Checking artwork after native Art wake or entry';
    return this.run(function(request){
        return current(request).then(function(shown){
            if(own(shown))return self.delay(1500).then(function(){return current(request);});
            return shown;
        }).then(function(shown){
            if(own(shown))return {skipped:true};
            if(!/^SAM[-_]/.test(shown))throw Error('Current artwork unknown; no automatic write');
            return selectVerified(request,id,self.delay);
        });
    }).then(function(r){
        if(self.gen===gen&&self.saved.enabled){self.note=r.skipped?'Personal artwork already selected':r.verification==='image_selected'?'Requested photo reported shown by Art event':'Personal artwork verified by Art API';if(!r.skipped)self.last=new Date().toISOString();self.log(self.note);}
        return r;
    },function(e){if(self.gen===gen&&self.saved.enabled){self.note=e.message;self.log('Automatic restoration stopped');}throw e;});
};
Controller.prototype.timerBackup=function(){
    try{
        var b=JSON.parse(fs.readFileSync(this.timerBackupFile,'utf8'));
        if(!b||!timerValue(b.original)||!timerValue(b.previous))throw Error('Timer backup unreadable; no changes made');
        return {original:b.original,previous:b.previous};
    }catch(e){if(e.code==='ENOENT')return null;throw e;}
};
Controller.prototype.sensorSettings=function(){
    var self=this;return this.run(function(request){return request('get_artmode_settings').then(function(d){return {settings:settings(d),timerBackup:self.timerBackup()};});});
};
Controller.prototype.setMotionTimer=function(value){
    var self=this;if(!timerValue(value))return Promise.reject(Error('Invalid motion sleep timer'));
    return this.run(function(request){
        function read(){return request('get_artmode_settings').then(settings);}
        function verify(){
            return read().then(function(rows){
                var current=motionTimer(rows);
                if(current&&current.value===value)return rows;
                return self.delay(1000).then(read).then(function(rows2){var t=motionTimer(rows2);if(!t||t.value!==value)throw Error('Motion timer not confirmed; read settings again before retrying');return rows2;});
            });
        }
        return read().then(function(rows){
            var before=motionTimer(rows),backup=self.timerBackup();
            if(!before||before.valid_values.indexOf(value)<0)throw Error('Timer value not supported by this TV');
            if(before.value===value)return {settings:rows,timerBackup:backup,changed:false};
            // Save the original and the immediately prior setting before dispatch.
            var record={original:backup?backup.original:before.value,previous:before.value,at:new Date().toISOString()};
            atomic.write(fs,self.timerBackupFile,JSON.stringify(record),{mode:384});
            return request('set_motion_timer',{value:value}).catch(function(e){if(!/Art request timed out: set_motion_timer/.test(e.message))throw e;})
                .then(function(){return self.delay(1000);}).then(verify).then(function(after){return {settings:after,timerBackup:self.timerBackup(),changed:true};});
        });
    });
};
Controller.prototype.inspect=function(){var self=this;return this.run(function(request){
    var r={};return request('get_artmode_status').then(function(d){r.mode=d.value==='on'?'on':d.value==='off'?'off':'unknown';return request('get_content_list',{category_id:CATEGORY});}).then(function(d){r.photos=photos(d);return request('get_artmode_settings').then(function(s){r.settings=settings(s);},function(e){r.settings=[];r.settingsError=e.message;});}).then(function(){try{r.timerBackup=self.timerBackup();}catch(e){r.timerBackupError=e.message;}return r;});
});};
Controller.prototype.show=function(id){var self=this;if(!own(id))return Promise.reject(Error('Only personal photos can be selected'));return this.run(function(request){return request('get_artmode_status').then(function(d){if(d.value!=='on')throw Error('Enter Art Mode with the remote first');return request('get_content_list',{category_id:CATEGORY});}).then(function(d){if(!photos(d).some(function(p){return p.id===id;}))throw Error('Photo not found');return selectVerified(request,id,self.delay);});});};
module.exports={Controller:Controller,Gate:Gate,Channel:Channel,config:config,photos:photos,settings:settings,localHost:localHost,maskedControl:maskedControl,hostClient:hostClient,nativeState:nativeState,NATIVE_READ:NATIVE_READ,selectVerified:selectVerified,shownEvent:shownEvent};
