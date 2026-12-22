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
function settings(d){var a=parse(d.data);if(!Array.isArray(a))throw Error('Invalid settings');return a.filter(function(p){return p&&['brightness','color_temperature','motion_sensitivity','motion_timer','brightness_sensor_setting','night_mode'].indexOf(p.item)>=0;}).map(function(p){return {item:p.item,value:String(p.value).slice(0,80)};});}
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
    if(this.trace)this.record('reply:'+String(d.event||'unknown')+':'+(match?'matched':'unmatched'));
    if(p&&match){clearTimeout(p.timer);this.pending=null;if(d.event==='error'||d.error)p.no(Error('Art request refused'));else p.ok(d);}
    this.event(d);
};
Channel.prototype.request=function(name,params){
    var self=this;return this.wait.then(function(){
        if(self.closed||self.pending)throw Error('Art channel busy or closed');
        if(!self.hostId)throw Error('No distinct Art host'+self.diagnostic());
        return new Promise(function(ok,no){
            var id='vetro-'+crypto.randomBytes(12).toString('hex'),data=Object.assign({request:name},params||{},{id:id});
            self.record('sent:'+name);var timer=setTimeout(function(){self.pending=null;no(Error('Art request timed out: '+name+self.diagnostic()));},REQUEST_TIMEOUT);
            self.pending={id:id,ok:ok,no:no,timer:timer};
            try{self.socket.write(remote.encodeFrame(JSON.stringify({method:'ms.channel.emit',params:{event:'art_app_request',to:self.hostId,data:JSON.stringify(data)}})));}catch(e){clearTimeout(timer);self.pending=null;no(e);}
        });
    });
};
function select(c,id){if(!own(id))return Promise.reject(Error('Only personal photos can be selected'));return c.request('select_image',{content_id:id,category_id:CATEGORY,show:true});}
function Controller(opts){
    opts=opts||{};var self=this;this.file=opts.file||'/opt/usr/home/owner/share/vetro-local-art.json';this.make=opts.make||function(e,c){return new Channel(e,c,{hint:self.hint,port:self.port});};
    this.saved={enabled:false,photo:''};this.note='Disabled';this.connected=false;this.active=false;this.gate=new Gate();this.busy=false;this.last=null;
    try{this.saved=config(JSON.parse(fs.readFileSync(this.file,'utf8')));}catch(e){if(e.code!=='ENOENT')this.note='Saved configuration unreadable; disabled';}
}
Controller.prototype.setAddress=function(hint,port){this.hint=hint;this.port=port;};
Controller.prototype.status=function(){return {enabled:this.saved.enabled,photo:this.saved.photo,connected:this.connected,note:this.note,last:this.last};};
Controller.prototype.start=function(){this.active=true;this.connect();};
Controller.prototype.stop=function(){this.active=false;clearTimeout(this.retry);this.retry=null;this.gate=new Gate();if(this.channel){var c=this.channel;this.channel=null;c.close();}this.connected=false;};
Controller.prototype.connect=function(){
    var self=this;if(!this.active||!this.saved.enabled||this.channel)return;
    this.note='Waiting for local Art API';this.gate=new Gate();
    var c;try{c=this.make(function(d){
        if(self.channel!==c||!self.saved.enabled)return;
        if(self.gate.event(d,Date.now())){
            if(self.busy||c.pending){self.note='Skipped while busy';return;}
            select(c,self.saved.photo).then(function(){if(self.channel===c){self.last=new Date().toISOString();self.note='Photo restore acknowledged';}},function(e){if(self.channel===c)self.note=e.message;});
        }
    },function(e){
        if(self.channel!==c)return;self.channel=null;self.connected=false;self.gate=new Gate();self.note=e.message;
        if(self.active&&self.saved.enabled){self.retry=setTimeout(function(){self.retry=null;self.connect();},60000);if(self.retry.unref)self.retry.unref();}
    });}catch(e){self.note=e.message;self.retry=setTimeout(function(){self.retry=null;self.connect();},60000);if(self.retry.unref)self.retry.unref();return;}this.channel=c;
    c.wait.then(function(){if(self.channel===c){self.connected=true;self.note='Listening for native Art Mode transitions';}},function(){});
};
Controller.prototype.save=function(p){
    var next=config(p);atomic.write(fs,this.file,JSON.stringify(next),{mode:384});this.stop();this.saved=next;this.note=next.enabled?'Waiting for local Art API':'Disabled';this.start();return this.status();
};
Controller.prototype.run=function(fn){
    var self=this;if(this.busy)return Promise.reject(Error('Art operation already in progress'));this.busy=true;
    var c;return Promise.resolve().then(function(){c=self.make();return c.wait;}).then(function(){return fn(c);}).then(function(d){if(c)c.close();self.busy=false;return d;},function(e){if(c)c.close();self.busy=false;throw e;});
};
Controller.prototype.inspect=function(){return this.run(function(c){
    var r={};return c.request('get_artmode_status').then(function(d){r.mode=d.value==='on'?'on':d.value==='off'?'off':'unknown';return c.request('get_content_list',{category_id:CATEGORY});}).then(function(d){r.photos=photos(d);return c.request('get_artmode_settings').then(function(s){r.settings=settings(s);},function(e){r.settings=[];r.settingsError=e.message;});}).then(function(){return r;});
});};
Controller.prototype.show=function(id){if(!own(id))return Promise.reject(Error('Only personal photos can be selected'));return this.run(function(c){return c.request('get_artmode_status').then(function(d){if(d.value!=='on')throw Error('Enter Art Mode with the remote first');return c.request('get_content_list',{category_id:CATEGORY});}).then(function(d){if(!photos(d).some(function(p){return p.id===id;}))throw Error('Photo not found');return select(c,id);}).then(function(){return {ok:true};});});};
module.exports={Controller:Controller,Gate:Gate,Channel:Channel,config:config,photos:photos,settings:settings,localHost:localHost,maskedControl:maskedControl,hostClient:hostClient};
