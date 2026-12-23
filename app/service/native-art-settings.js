'use strict';
// Manual Art settings only. No polling, wake commands or photo automation.
var fs=require('fs'),tls=require('tls'),crypto=require('crypto'),os=require('os'),net=require('net');
var atomic=require('./atomic-file.js'),remote=require('./samsung-remote.js');
var frameLimit=1024*1024,REQUEST_TIMEOUT=12000;
function parse(s){return typeof s==='string'?JSON.parse(s):s;}
function localHost(hint,interfaces){
    if(!interfaces){try{interfaces=os.networkInterfaces();}catch(e){interfaces={};}}var all=[];
    Object.keys(interfaces).forEach(function(k){(interfaces[k]||[]).forEach(function(a){if(a&&!a.internal&&net.isIP(a.address)===4&&a.address.indexOf('169.254.')!==0&&a.address.indexOf('127.')!==0)all.push({address:a.address,name:k});});});
    hint=String(hint||'').replace(/^::ffff:/,'');
    if(all.some(function(a){return a.address===hint;}))return hint;
    all.sort(function(a,b){function rank(n){return /^(eth|en)/i.test(n)?0:/^(wlan|wl)/i.test(n)?1:2;}return rank(a.name)-rank(b.name);});
    return all.length?all[0].address:'127.0.0.1';
}
function maskedControl(op,body){var mask=crypto.randomBytes(4),p=Buffer.alloc(6+body.length);p[0]=0x80|op;p[1]=0x80|body.length;mask.copy(p,2);for(var i=0;i<body.length;i++)p[6+i]=body[i]^mask[i%4];return p;}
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
    if(this.closed)return;this.buf=Buffer.concat([this.buf,b]);if(this.buf.length>frameLimit)throw Error('Art response too large');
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
        if(n>frameLimit)throw Error('Art response too large');if(x.length<off+n)return;
        var body=x.slice(off,off+n);this.buf=x.slice(off+n);
        if(op===8){this.close(Error('Art channel closed'));return;}
        if(op===9){if(!fin||n>125)throw Error('Invalid ping');this.socket.write(maskedControl(10,body));continue;}
        if(op===10)continue;
        if(op===1){if(this.parts.length)throw Error('Unexpected text fragment');}
        else if(op!==0||!this.parts.length)throw Error('Unsupported art frame');
        this.parts.push(body);this.partBytes+=body.length;if(this.partBytes>frameLimit)throw Error('Art response too large');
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
    // image_selected is often an asynchronous broadcast without request_id.
    // Accept only exact post-dispatch personal photo IDs and is_shown=Yes.
    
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
            self.pending={id:id,name:name,ok:ok,no:no,timer:timer};
            try{self.socket.write(remote.encodeFrame(JSON.stringify({method:'ms.channel.emit',params:{event:'art_app_request',to:self.hostId,data:JSON.stringify(data)}})));}catch(e){clearTimeout(timer);self.pending=null;no(e);}
        });
    });
};
var SPEC={brightness:{min:0,max:10},color_temperature:{min:-5,max:5},motion_sensitivity:{min:1,max:3},motion_timer:{values:['off','5','15','30','60','120','180','240']},brightness_sensor_setting:{values:['on','off']}};
var FRONT='memory/appfw/current_fullscreen_appid',SOURCE='memory/system/source_type',POWER='memory/pm/state';
var NATIVE_READ=[FRONT,SOURCE,POWER].map(function(k){return '/usr/bin/buxton2ctl get memory '+k+' || exit 1';}).join('; ');
function isAwake(text){
    var v={};String(text||'').split('\n').forEach(function(l){var m=/^\[memory\] (\S+) = (?:String|Int32): (.*)$/.exec(l.trim());if(m)v[m[1]]=m[2];});
    return v[FRONT]==='org.tizen.art-app'&&v[SOURCE]==='-1'&&v[POWER]==='1';
}
function has(o,k){return Object.prototype.hasOwnProperty.call(o,k);}
function integer(x){return (typeof x==='number'||typeof x==='string'&&/^-?\d+$/.test(x))&&Number.isInteger(Number(x));}
function rows(d){
    var list=parse(d.data);if(!Array.isArray(list))throw Error('Invalid Art settings reply');
    return Object.keys(SPEC).concat(['night_mode']).reduce(function(out,k){
        var matches=list.filter(function(x){return x&&x.item===k;});if(matches.length!==1)return out;
        var x=matches[0],v=String(x.value),spec=SPEC[k],values=[];
        if(k==='night_mode'){if(v==='on'||v==='off')out.push({item:k,value:v,values:[],writable:false});return out;}
        if(spec.values){
            if(k==='motion_timer'){try{var a=parse(x.valid_values);if(Array.isArray(a))values=spec.values.filter(function(z){return a.some(function(y){return String(y)===z;});});}catch(e){}}
            else values=spec.values.slice();
        }else if(integer(x.min)&&integer(x.max)){
            var lo=Math.max(spec.min,Number(x.min)),hi=Math.min(spec.max,Number(x.max));
            for(var i=lo;i<=hi;i++)values.push(String(i));
        }
        // Display the returned value, but never offer an unreported or invalid setting.
        if(v.length<=20&&(/^-?\d+$/.test(v)||v==='on'||v==='off'))out.push({item:k,value:v,values:values,writable:values.indexOf(v)>=0});
        return out;
    },[]);
}
function find(list,item){return list.filter(function(r){return r.item===item;})[0];}
function validValue(item,value){if(!has(SPEC,item)||typeof value!=='string')return false;var s=SPEC[item];return s.values?s.values.indexOf(value)>=0:integer(value)&&Number(value)>=s.min&&Number(value)<=s.max;}
function readBackup(file){
    var b;try{b=JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return {};throw Error('Art settings backup unreadable; no changes made');}
    if(!b||typeof b!=='object'||Array.isArray(b))throw Error('Art settings backup invalid');
    Object.keys(b).forEach(function(k){var r=b[k];if(!r||!validValue(k,r.original)||!validValue(k,r.previous))throw Error('Art settings backup invalid');});
    return b;
}
function Settings(opts){
    opts=opts||{};this.file=opts.file||'/opt/usr/home/owner/share/vetro-native-art-settings-backup.json';this.readNative=opts.readNative;this.make=opts.make||function(hint,port){return new Channel(null,null,{hint:hint,port:port});};
    this.delay=opts.delay||function(ms){return new Promise(function(ok){setTimeout(ok,ms);});};this.busy=false;
}
Settings.prototype.run=function(hint,port,fn){
    var self=this,ch;if(self.busy)return Promise.reject(Error('Art operation already in progress'));self.busy=true;
    function awake(){return Promise.resolve().then(function(){return self.readNative();}).then(function(s){if(!isAwake(s))throw Error('Enter Art Mode with the remote and wait for the image first');});}
    function request(name,p){return awake().then(function(){return ch.request(name,p);});}
    function finish(){if(ch)ch.close();self.busy=false;}
    return awake().then(function(){ch=self.make(hint,port);return ch.wait;}).then(function(){return fn(request);}).then(function(x){finish();return x;},function(e){finish();throw e;});
};
Settings.prototype.inspect=function(hint,port){
    var self=this;return this.run(hint,port,function(request){return request('get_artmode_settings').then(function(d){return {settings:rows(d),backup:readBackup(self.file)};});});
};
Settings.prototype.change=function(hint,port,p){
    var self=this;if(!p||p.confirmed!==true||!validValue(p.item,p.value)||!validValue(p.item,p.expected))return Promise.reject(Error('Invalid or unconfirmed Art setting'));
    return this.run(hint,port,function(request){
        function read(){return request('get_artmode_settings').then(rows);}
        return read().then(function(before){
            var r=find(before,p.item),backup=readBackup(self.file);
            if(!r||!r.writable||r.values.indexOf(p.value)<0)throw Error('Value not supported by this TV');
            if(r.value!==p.expected)throw Error('Setting changed; reload settings before retrying');
            if(r.value===p.value)return {settings:before,backup:backup,changed:false};
            backup[p.item]={original:backup[p.item]?backup[p.item].original:r.value,previous:r.value,at:new Date().toISOString()};
            atomic.write(fs,self.file,JSON.stringify(backup),{mode:384});
            var cmd='set_'+p.item;
            return request(cmd,{value:p.value}).catch(function(e){if(!/Art request timed out: set_/.test(e.message))throw e;}).then(function(){return self.delay(1000);}).then(read).then(function(after){
                var v=find(after,p.item);if(!v||v.value!==p.value)throw Error('Setting not confirmed; reload before retrying. Previous value is backed up.');
                return {settings:after,backup:backup,changed:true};
            });
        });
    });
};
module.exports={Settings:Settings,Channel:Channel,rows:rows,isAwake:isAwake,NATIVE_READ:NATIVE_READ,validValue:validValue};
