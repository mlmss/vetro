'use strict';
// Experimental local Frame control. No Samsung account, cloud, shell or sensor writes.
var fs=require('fs'),tls=require('tls'),crypto=require('crypto'),os=require('os'),net=require('net');
var atomic=require('./atomic-file.js'), remote=require('./samsung-remote.js');
var upload=(function(){
var MAX_BYTES=10*1024*1024;
function jpeg(b){
    if(!Buffer.isBuffer(b)||b.length<16||b.length>MAX_BYTES||b[0]!==255||b[1]!==216||b[b.length-2]!==255||b[b.length-1]!==217)throw Error('Choose a JPEG image up to 10 MiB');
    var i=2,dimensions=null;
    while(i+4<=b.length){
        if(b[i++]!==255)break;
        while(i<b.length&&b[i]===255)i++;
        var marker=b[i++];if(marker===218)break;
        if(i+2>b.length)break;
        var n=b.readUInt16BE(i);if(n<2||i+n>b.length)break;
        if(marker===192||marker===193||marker===194){
            if(n<8||b[i+2]!==8)throw Error('Unsupported JPEG');
            var h=b.readUInt16BE(i+3),w=b.readUInt16BE(i+5);
            if(!w||!h||w>12000||h>12000||w*h>60000000)throw Error('JPEG dimensions exceed the upload limit');
            dimensions={width:w,height:h};
        }
        i+=n;
    }
    if(!dimensions||marker!==218)throw Error('Invalid JPEG image');
    return dimensions;
}
function newId(){var b=crypto.randomBytes(16);b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;var h=b.toString('hex');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);}
function prepare(body,id,connectionId,matte,portrait){
    var date=new Date().toISOString().slice(0,19).replace(/-/g,':').replace('T',' ');
    return {request_id:id,file_type:'jpg',file_size:body.length,image_date:date,matte_id:matte||'none',portrait_matte_id:portrait||'none',conn_info:{d2d_mode:'socket',connection_id:connectionId,id:id}};
}
function endpoint(d,host){
    if(!d||d.event!=='ready_to_use')throw Error('TV did not offer a D2D upload');
    var c=typeof d.conn_info==='string'?JSON.parse(d.conn_info):d.conn_info;
    if(!c||typeof c!=='object'||net.isIP(c.ip)!==4||(c.ip!==host&&c.ip!=='127.0.0.1'))throw Error('TV offered a non-local upload address');
    var port=Number(c.port);if(!Number.isInteger(port)||port<1024||port>65535||port===8002||port===8199)throw Error('Invalid TV upload port');
    if(typeof c.key!=='string'&&typeof c.key!=='number'||String(c.key).length<1||String(c.key).length>256)throw Error('Invalid TV upload key');
    if(c.secured!==undefined&&[true,false,'true','false'].indexOf(c.secured)<0)throw Error('Invalid TV upload security flag');
    return {host:c.ip,port:port,key:c.key,secured:c.secured===true||c.secured==='true'};
}
function header(body,key){
    var h=Buffer.from(JSON.stringify({num:0,total:1,fileLength:body.length,fileName:'image',fileType:'jpg',secKey:key,version:'0.0.1'}),'utf8'),n=Buffer.alloc(4);
    n.writeUInt32BE(h.length,0);return Buffer.concat([n,h]);
}
function transfer(channel,d,body,guard,connector){
    var ep=endpoint(d,channel.host);if(ep.port===channel.port)throw Error('Invalid TV upload port');
    return new Promise(function(ok,no){
        var done=false,socket,timer=setTimeout(function(){finish(Error('TV image transfer timed out'));},20000);
        function finish(e){if(done)return;done=true;clearTimeout(timer);if(channel.uploadSocket===socket)channel.uploadSocket=null;if(socket)socket.destroy();if(e)no(e);else ok();}
        function connected(){
            if(done||channel.closed||!guard())return finish(Error('Art upload cancelled'));
            try{socket.write(header(body,ep.key));socket.end(body,function(){finish();});}catch(e){finish(Error('TV image transfer failed'));}
        }
        try{
            var opts={host:ep.host,port:ep.port};
            if(ep.secured)opts.rejectUnauthorized=false; // only the validated TV address, like Art websocket
            socket=(connector||(ep.secured?tls.connect:net.connect))(opts,connected);
            channel.uploadSocket=socket;
            socket.on('error',function(){finish(Error('TV image transfer failed'));});
            socket.on('close',function(){if(!done)finish(Error('TV image transfer interrupted'));});
        }catch(e){finish(Error('TV image transfer failed'));}
    });
}
function matches(p,d){
    var w=Number(p.width),h=Number(p.height);
    if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1)return false;
    // The native importer can downscale photos.
    // Compare the aspect ratio with at most one output pixel of rounding, including EXIF rotation.
    function same(sw,sh){
        return w<=sw&&h<=sh&&Math.abs(w*sh-h*sw)<=Math.max(sw,sh);
    }
    return same(d.width,d.height)||same(d.height,d.width);
}
return {MAX_BYTES:MAX_BYTES,jpeg:jpeg,newId:newId,prepare:prepare,endpoint:endpoint,header:header,transfer:transfer,matches:matches};

})();
var frameLimit=1024*1024, CATEGORY='MY-C0002', WINDOW=10000, REQUEST_TIMEOUT=20000;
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
function photos(d){var a=parse(d.content_list);if(!Array.isArray(a))throw Error('Invalid photo list');return a.filter(function(p){return p&&own(p.content_id)&&p.category_id===CATEGORY;}).slice(0,500).map(function(p){var out={id:p.content_id,width:p.width,height:p.height,matte:String(p.matte_id||'').slice(0,80)};if(validMatte(p.portrait_matte_id))out.portraitMatte=p.portrait_matte_id;return out;});}
function validMatte(v){return typeof v==='string'&&/^(?:none|[a-zA-Z0-9-]{1,40}_[a-zA-Z0-9-]{1,40})$/.test(v);}
function portraitFor(matte,photo,options){
    if(matte==='none')return 'none';
    var flexible='flexible_'+matte.split('_')[1];
    if(options.some(function(o){return o.id===flexible;}))return flexible;
    return validMatte(photo.portraitMatte)?photo.portraitMatte:'none';
}
function mutationId(name){return name==='delete_image_list'||matteRequest(name);}
function matteRequest(name){return name==='change_matte'||name==='get_content_matte_list';}
function matteEvent(d,p){return !!(p&&p.name==='change_matte'&&d.event==='matte_changed'&&d.content_id===p.photo&&d.matte_id===p.matte&&!d.error&&d.stat!=='fail');}
function matteListValue(d,photo){
    var a=parse(d.content_matte_list);
    if(!Array.isArray(a))throw Error('Invalid content matte list');
    var matches=a.filter(function(p){return p&&p.content_id===photo;});
    if(matches.length!==1||!validMatte(matches[0].matte_id))return null;
    return {matte:matches[0].matte_id,portraitMatte:validMatte(matches[0].portrait_matte_id)?matches[0].portrait_matte_id:undefined};
}
function matteRefusal(name,d){
    // Diagnostic only for matte operations: never expose raw response payloads.
    var code=d.error_code;
    if(code===undefined)code=d.errorCode;
    if(code===undefined&&d.error&&typeof d.error==='object')code=d.error.code;
    if(code===undefined)code=d.error;
    var str=typeof code==='number'||typeof code==='string'?String(code):'';
    if(!/^(?:-?[0-9]{1,8}|[A-Z][A-Z_]{1,40})$/.test(str))str='unknown';
    return Error('Art request refused: '+name+' (Samsung error '+str+')');
}
// Only identifiers explicitly advertised by the TV. Some versions list full IDs,
// newer ones list the styles and colours separately.
function matteOptions(d){
    function list(value){var a=parse(value);return Array.isArray(a)?a.slice(0,100):[];}
    function id(v,fields){
        if(v&&typeof v==='object'){for(var i=0;i<fields.length;i++)if(typeof v[fields[i]]==='string'){v=v[fields[i]];break;}}
        return typeof v==='string'&&/^[a-zA-Z0-9-]{1,40}(?:_[a-zA-Z0-9-]{1,40})?$/.test(v)?v:'';
    }
    var types=list(d.matte_type_list||d.matte_list||d.matte_types).map(function(v){return id(v,['matte_type','matte_type_id','matte_id','type','id','name']);}).filter(Boolean);
    var colors=list(d.matte_color_list).map(function(v){return id(v,['color','matte_color','color_id','id','name']);}).filter(function(v){return v&&v.indexOf('_')<0;});
    var out=[],seen={};
    function add(style,color){
        var value=style==='none'?'none':style+'_'+color;
        if(!seen[value]&&out.length<500){seen[value]=true;out.push({id:value,style:style,color:color});}
    }
    types.forEach(function(t){
        if(t==='none'){add('none','');return;}
        var p=t.split('_');if(p.length===2)add(p[0],p[1]);else colors.forEach(function(c){add(t,c);});
    });
    if(!out.length)throw Error('TV matte options could not be read');
    add('none','');return out;
}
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
    if(this.closed)return;this.closed=true;if(this.uploadSocket)this.uploadSocket.destroy();clearTimeout(this.timer);clearTimeout(this.readyTimer);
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
    if(p){try{var r=parse(d.request_id);match=r&&typeof r==='object'?r.id===p.id:d.request_id===p.id;}catch(e){match=d.request_id===p.id;}if((p.name==='send_image'||mutationId(p.name))&&d.id===p.id)match=true;}
    // image_selected is often an asynchronous broadcast without request_id.
    // Accept only exact post-dispatch personal photo IDs and is_shown=Yes.
    var selectionEvent=!!(p&&p.name==='select_image'&&shownEvent(d,p.photo));
    var changed=matteEvent(d,p);
    if(this.trace)this.record('reply:'+String(d.event||'unknown')+':'+(match?'matched':selectionEvent?'selection-event':changed?'matte-event':'unmatched'));
    if(p&&(match||selectionEvent||changed)){clearTimeout(p.timer);this.pending=null;if(d.event==='error'||d.error||(mutationId(p.name)&&d.stat==='fail'))p.no(matteRequest(p.name)||p.name==='get_matte_list'?matteRefusal(p.name,d):Error('Art request refused'));else p.ok(d);}
    this.event(d);
};
Channel.prototype.request=function(name,params,requestId){
    var self=this;return this.wait.then(function(){
        if(self.closed||self.pending)throw Error('Art channel busy or closed');
        if(!self.hostId)throw Error('No distinct Art host'+self.diagnostic());
        return new Promise(function(ok,no){
            var id=requestId||(mutationId(name)?upload.newId():'vetro-'+crypto.randomBytes(12).toString('hex')),data=Object.assign({request:name},params||{},{id:id});
            if(mutationId(name))data.request_id=id;
            self.record('sent:'+name);var timer=setTimeout(function(){self.pending=null;no(Error('Art request timed out: '+name+self.diagnostic()));},REQUEST_TIMEOUT);
            self.pending={id:id,name:name,photo:(name==='select_image'||name==='change_matte')&&params?params.content_id:null,matte:name==='change_matte'&&params?params.matte_id:null,ok:ok,no:no,timer:timer};
            try{self.socket.write(remote.encodeFrame(JSON.stringify({method:'ms.channel.emit',params:{event:'art_app_request',to:self.hostId,data:JSON.stringify(data)}})));}catch(e){clearTimeout(timer);self.pending=null;no(e);}
        });
    });
};
Channel.prototype.uploadPhoto=function(body,guard,matte,portrait){
    var self=this,id=upload.newId(),connectionId=crypto.randomBytes(4).readUInt32BE(0);
    return this.request('send_image',upload.prepare(body,id,connectionId,matte,portrait),id).then(function(d){
        if(self.closed||!guard())throw Error('Art upload cancelled before transfer');
        return upload.transfer(self,d,body,guard);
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
// An MSF restart can leave an older Art app alive but unregistered.
// Only the exact native, awake HDMI 1 state can authorize a graceful termination.
var MSF_PROBE=[
    'proc_start(){ sed "s/^.*) //" /proc/"$1"/stat 2>/dev/null | awk \'{print $20}\'; }',
    'get_msf(){',
    '  msf_info=$(systemctl show msf-server.service -p MainPID -p NRestarts) || return 1',
    '  msf_pid=$(printf "%s\\n" "$msf_info" | awk -F= \'$1=="MainPID"{print $2}\')',
    '  restarts=$(printf "%s\\n" "$msf_info" | awk -F= \'$1=="NRestarts"{print $2}\')',
    '  case "$msf_pid" in ""|0|*[!0-9]*) return 1;; esac',
    '  case "$restarts" in ""|*[!0-9]*) return 1;; esac',
    '  [ "$(cat /proc/"$msf_pid"/comm 2>/dev/null)" = "msf-server" ] || return 1',
    '  msf_start=$(proc_start "$msf_pid")',
    '  case "$msf_start" in ""|*[!0-9]*) return 1;; esac',
    '  msf="$msf_pid:$msf_start"',
    '  art_pid=$(ps -eo pid,comm | awk \'$2=="DN_izen.art-app" {print $1}\')',
    '  art=none',
    '  case "$art_pid" in ""|0|*[!0-9]*) return 0;; esac',
    '  [ "$(cat /proc/"$art_pid"/comm 2>/dev/null)" = "DN_izen.art-app" ] || return 0',
    '  art_start=$(proc_start "$art_pid")',
    '  case "$art_start" in ""|*[!0-9]*) return 0;; esac',
    '  art="$art_pid:$art_start"',
    '}',
    'is_kodi(){',
    '  [ "$(buxton2ctl get memory memory/appfw/current_fullscreen_appid 2>/dev/null)" = "[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.tv-viewer" ] &&',
    '  [ "$(buxton2ctl get memory memory/system/source_type 2>/dev/null)" = "[memory] memory/system/source_type = Int32: 13" ] &&',
    '  [ "$(buxton2ctl get memory memory/tvs/sourcetype 2>/dev/null)" = "[memory] memory/tvs/sourcetype = String: SOURCE_TYPE_HDMI1" ] &&',
    '  [ "$(buxton2ctl get memory memory/pm/state 2>/dev/null)" = "[memory] memory/pm/state = Int32: 1" ]',
    '}'
].join('\n');
var MSF_READ=MSF_PROBE+'\nget_msf || exit 1\nboot=$(cat /proc/sys/kernel/random/boot_id) || exit 1\nprintf "BOOT=%s\\nMSF=%s\\nRESTARTS=%s\\nART=%s\\n" "$boot" "$msf" "$restarts" "$art"\nif is_kodi; then echo KODI=1; else echo KODI=0; fi\n';
function msfInfo(r){
    if(!r||r.exit_code!==0||r.timed_out)return null;
    var m=/^BOOT=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\r?\nMSF=([1-9][0-9]*:[0-9]+)\r?\nRESTARTS=([0-9]+)\r?\nART=(none|[1-9][0-9]*:[0-9]+)\r?\nKODI=([01])$/.exec(String(r.stdout||'').trim());
    if(!m)return null;
    var restart=Number(m[3]),ms=Number(m[2].split(':')[1]),as=m[4]==='none'?null:Number(m[4].split(':')[1]);
    if(!Number.isSafeInteger(restart)||!Number.isSafeInteger(ms)||(as!==null&&!Number.isSafeInteger(as)))return null;
    return {boot:m[1],msf:m[2],key:m[1]+':'+m[2],restarts:restart,art:m[4],newer:as!==null&&ms>as,kodi:m[5]==='1'};
}
function msfTerminate(info){
    if(!info||!/^\d+:\d+$/.test(info.msf)||!/^[-0-9a-f]{36}$/.test(info.boot)||!/^\d+:\d+$/.test(info.art))throw Error('Invalid MSF repair identity');
    return MSF_PROBE+'\nget_msf || exit 1\n'+
        '[ "$(cat /proc/sys/kernel/random/boot_id 2>/dev/null)" = "'+info.boot+'" ] || { echo "MSF_REPAIR=guard"; exit 0; }\n'+
        '[ "$msf" = "'+info.msf+'" ] && [ "$art" = "'+info.art+'" ] || { echo "MSF_REPAIR=guard"; exit 0; }\n'+
        'is_kodi || { echo "MSF_REPAIR=guard"; exit 0; }\n'+
        'app_launcher -t org.tizen.art-app || exit 1\n'+
        'sleep 1\n'+
        'art_status=$(app_launcher -r org.tizen.art-app 2>&1)\n'+
        'if printf "%s\\n" "$art_status" | grep -Fx "result: not running" >/dev/null; then echo MSF_REPAIR=terminated; else echo MSF_REPAIR=uncertain; fi\n';
}
function missingHost(e){return /^No distinct Art host\b/.test(String(e&&e.message))&&/\bhost:(?:self|missing)(?:,|\])/.test(String(e&&e.message));}
function monotonic(){var t=process.hrtime();return t[0]*1000+t[1]/1e6;}
function Controller(opts){
    opts=opts||{};var self=this;this.file=opts.file||'/opt/usr/home/owner/share/vetro-local-art.json';this.make=opts.make||function(e,c){return new Channel(e,c,{hint:self.hint,port:self.port});};
    this.readNative=opts.readNative||function(){return Promise.reject(Error('Native power status unavailable'));};this.readMonitor=opts.readMonitor||this.readNative;this.canOperate=opts.canOperate||function(){return true;};
    this.ready=opts.ready||function(){return true;};this.rootConnected=opts.rootConnected||function(){return true;};this.now=opts.now||monotonic;this.delay=opts.delay||function(ms){return new Promise(function(ok){setTimeout(ok,ms);});};
    this.saved={enabled:false,photo:''};this.note='Disabled';this.connected=false;this.active=false;this.busy=false;this.last=null;this.native='unknown';this.stable=null;this.events=[];this.gen=0;this.transition=null;this.operation=null;this.pendingEntry=null;this.lastReconcileAt=null;
    this.msfExecute=opts.msfExecute||null;this.msfLast=null;this.msfChanged=false;this.msfFailure=false;this.msfNext=0;this.msfAttempted=null;this.msfNote="Not yet inspected";this.msfRepairs=0;this.msfAttemptFile=this.file+".msf-attempt";this.msfStoreError=false;
    if(this.msfExecute){try{var guardKey=String(fs.readFileSync(this.msfAttemptFile,"utf8")).trim();if(!/^[-0-9a-f]{36}:[1-9][0-9]*:[0-9]+$/.test(guardKey))throw Error("Invalid repair guard");this.msfAttempted=guardKey;}catch(e){if(e.code!=="ENOENT")this.msfStoreError=true;}}
    try{this.saved=config(JSON.parse(fs.readFileSync(this.file,'utf8')));}catch(e){
        if(e.code!=='ENOENT')this.note='Saved configuration unreadable; disabled';
        else if(opts.legacyFile){try{var old=config(JSON.parse(fs.readFileSync(opts.legacyFile,'utf8')));this.saved={enabled:false,photo:old.photo};this.note='Previous photo retained; enable restoration explicitly';}catch(x){}}
    }
    if(this.saved.enabled)this.note='Waiting for native Art Mode transition';
}
Controller.prototype.setAddress=function(hint,port){this.hint=hint;this.port=port;};
Controller.prototype.log=function(event){this.events.push({time:new Date().toISOString(),event:event});if(this.events.length>24)this.events.shift();};
Controller.prototype.status=function(){return {enabled:this.saved.enabled,photo:this.saved.photo,connected:this.connected,note:this.note,last:this.last,native:this.native,msfRecovery:{note:this.msfNote,pending:this.msfFailure,repairs:this.msfRepairs},events:this.events.slice()};};
Controller.prototype.start=function(){this.active=true;this.schedule(0);};
Controller.prototype.stop=function(){this.active=false;this.gen++;clearTimeout(this.timer);this.timer=null;this.transition=null;this.native='unknown';this.stable=null;this.pendingEntry=null;this.lastReconcileAt=null;this.msfFailure=false;this.msfNote="Waiting for native Art";this.cancel();};
Controller.prototype.cancel=function(){var op=this.operation;if(op){op.cancelled=true;if(op.channel)op.channel.close();}this.connected=false;};
Controller.prototype.schedule=function(ms){var self=this;clearTimeout(this.timer);if(!this.active||(!this.saved.enabled&&!this.busy))return;this.timer=setTimeout(function(){self.timer=null;self.tick();},ms);if(this.timer.unref)this.timer.unref();};
Controller.prototype.save=function(p){
    if(this.deleting)throw Error('Wait for the photo deletion to finish');
    var next=config(p);atomic.write(fs,this.file,JSON.stringify(next),{mode:384});this.stop();this.saved=next;this.note=next.enabled?'Waiting for native Art Mode transition':'Disabled';this.start();return this.status();
};
Controller.prototype.checkMsf=function(state,previous,gen){
    var self=this;
    if(!this.msfExecute||!this.saved.enabled||this.busy||!this.canOperate()||!this.rootConnected())return Promise.resolve();
    if(state!=='art-awake'&&!(state==='other'&&this.msfFailure))return Promise.resolve();
    if(this.now()<this.msfNext&&!(this.msfFailure&&state==='other'&&previous!=='other'))return Promise.resolve();
    this.msfNext=this.now()+(this.msfFailure&&state==="other"?5000:30000);
    function live(){return self.active&&self.gen===gen&&self.saved.enabled&&!self.busy&&self.canOperate()&&self.rootConnected();}
    return Promise.resolve().then(function(){if(!live())return null;return self.msfExecute(MSF_READ,5000,live);}).then(function(r){
        if(!live())return;
        var info=msfInfo(r);
        if(!info){self.msfNote='MSF status unavailable; no repair';return;}
        if(self.msfLast&&self.msfLast!==info.key){self.msfChanged=true;self.log('MSF server generation changed');}
        self.msfLast=info.key;
        if(!self.msfFailure){self.msfNote='Watching MSF generation';return;}
        if(!(info.newer&&(info.restarts>0||self.msfChanged))){self.msfNote='No confirmed MSF restart with an older Art app; no repair';return;}
        if(self.msfStoreError){self.msfNote="MSF repair guard unreadable; no repair";return;}
        if(self.msfAttempted===info.key){self.msfNote='Already attempted for this MSF generation; no retry';return;}
        if(state!=='other'||!info.kodi){self.msfNote='MSF restart confirmed; waiting for awake HDMI 1';return;}
        // Consume before dispatch: uncertain results cannot cause another termination.
        try{atomic.write(fs,self.msfAttemptFile,info.key+"\n",{mode:384});}catch(e){self.msfStoreError=true;self.msfNote="MSF repair guard could not be saved; no repair";self.log(self.msfNote);return;}
        self.msfAttempted=info.key;self.msfNote='Attempting graceful Art app termination';
        self.log('MSF repair: confirmed HDMI 1; terminating older Art app once');
        return self.msfExecute(msfTerminate(info),8000,live).then(function(result){
            if(!live())return;
            if(result&&!result.timed_out&&result.exit_code===0&&/^MSF_REPAIR=terminated$/m.test(String(result.stdout||''))){
                self.msfRepairs++;self.msfFailure=false;self.msfChanged=false;self.msfNote='Art app terminated; waiting for native Art entry';
                self.log('MSF repair: Art app terminated; waiting for native Art entry');
            }else{
                self.msfNote='MSF repair skipped or unconfirmed; no retry';self.log(self.msfNote);
            }
        });
    }).catch(function(){if(live()){self.msfNote='MSF status or repair unavailable; no immediate retry';}});
};
Controller.prototype.tick=function(){
    var self=this,gen=this.gen;if(!this.active||(!this.saved.enabled&&!this.busy)||this.sampling)return Promise.resolve();
    if(!this.rootConnected()){
        if(this.native!=='unknown')this.log('Native state unavailable: root connection lost');
        this.native='unknown';this.stable=null;this.transition=null;this.cancel();
        if(this.saved.enabled)this.note='Native state unavailable; no Art writes';
        this.schedule(2500);return Promise.resolve();
    }
    if(!this.ready()){this.schedule(1000);return Promise.resolve();}
    this.sampling=true;
    return Promise.resolve().then(function(){return self.readMonitor(function(){return self.active&&self.gen===gen;});}).then(function(s){
        if(!self.active||self.gen!==gen)return;
        var prev=self.native,previousStable=self.stable;self.native=s;
        if(s!=='unknown')self.stable={state:s,at:self.now()};
        else if(self.stable&&self.now()-self.stable.at>10000)self.stable=null;
        if(prev!==s)self.log('Native state: '+s);
        if(s!=='art-awake'){
            // Keep a confirmed sleep/other observation across temporary loss of state.
            if(s==='art-asleep'||s==='other')self.pendingEntry=s;
            self.transition=null;if(self.busy)self.cancel();
            if(prev!==s&&self.saved.enabled)self.note=s==='art-asleep'?'Native Art standby; no Art connection':'Waiting for native Art Mode transition';
            return self.checkMsf(s,prev,gen);
        }
        var from=prev==='unknown'&&previousStable&&self.now()-previousStable.at<=10000?previousStable.state:prev;
        var recover=prev==='unknown'&&(self.lastReconcileAt===null||self.now()-self.lastReconcileAt>=30000);
        if(self.saved.enabled&&!self.transition&&(self.pendingEntry||from==='art-asleep'||from==='other'||recover)){
            var reason=self.pendingEntry||from;
            // Do not race the native app's late artwork replacement.
            self.transition={due:self.now()+6000,expires:self.now()+25000};
            self.log(reason==='art-asleep'?'Native Art wake detected':reason==='other'?'Native Art entry detected':'Art awake: reconciling after startup or state recovery');
            self.note='Waiting for Art display to settle';
        }
        if(!self.transition)return self.checkMsf(s,prev,gen);
        if(self.now()>self.transition.expires){self.transition=null;self.pendingEntry=null;self.lastReconcileAt=self.now();self.note='Art transition expired';return;}
        if(!self.busy&&self.canOperate()&&self.now()>=self.transition.due){
            self.transition=null;self.pendingEntry=null;self.lastReconcileAt=self.now();self.restore().catch(function(){});
        }
    }).catch(function(e){if(self.gen===gen){self.native='unknown';self.stable=null;self.transition=null;self.cancel();if(self.saved.enabled)self.note='Native state unavailable; no Art writes';self.log('Native state read failed');}})
      .finally(function(){self.sampling=false;if(self.active&&(self.saved.enabled||self.busy))self.schedule(self.transition?500:2500);});
};
Controller.prototype.run=function(fn){
    var self=this;if(this.busy||!this.canOperate())return Promise.reject(Error('Art operation already in progress'));
    var op={cancelled:false,channel:null};this.busy=true;this.operation=op;
    function live(){return !op.cancelled&&self.operation===op&&self.canOperate();}
    function awake(){
        if(!live())return Promise.reject(Error('Art operation cancelled'));
        return Promise.resolve().then(function(){return self.readNative(live);}).then(function(s){if(!live()||s!=='art-awake')throw Error('Art screen is not confirmed awake');});
    }
    function request(name,params){return awake().then(function(){
        if(!live())throw Error('Art operation cancelled');
        if(name==='select_image')op.selection={id:params.content_id,shown:false};
        return op.channel.request(name,params);
    });}
    request.uploadPhoto=function(body,matte,portrait){return awake().then(function(){
        if(!live())throw Error('Art upload cancelled');
        op.uploading=true;return op.channel.uploadPhoto(body,live,matte,portrait);
    });};
    request.uploadedIds=function(){return (op.added||[]).slice();};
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
            if(op.uploading&&d.event==='image_added'&&own(d.content_id)){op.added=op.added||[];if(op.added.length<20)op.added.push(d.content_id);}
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
        if(!live())throw Error('Art operation cancelled');self.connected=true;self.msfFailure=false;self.msfChanged=false;self.msfNote='Art host available';return fn(request);
    }).then(function(d){finish();return d;},function(e){
        if(live()&&self.saved.enabled&&self.msfExecute&&missingHost(e)){
            if(!self.msfFailure)self.log('Art host absent; checking for MSF restart');
            self.msfFailure=true;self.msfNext=0;self.msfNote='Art host unavailable; checking MSF generation';
        }
        finish();throw e;
    });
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
            if(own(shown))return self.delay(4000).then(function(){return current(request);});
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
Controller.prototype.inspect=function(){return this.run(function(request){
    var r={};return request('get_artmode_status').then(function(d){r.mode=d.value==='on'?'on':d.value==='off'?'off':'unknown';return request('get_content_list',{category_id:CATEGORY});}).then(function(d){r.photos=photos(d);return r;});
});};
Controller.prototype.show=function(id){var self=this;if(!own(id))return Promise.reject(Error('Only personal photos can be selected'));return this.run(function(request){return request('get_artmode_status').then(function(d){if(d.value!=='on')throw Error('Enter Art Mode with the remote first');return request('get_content_list',{category_id:CATEGORY});}).then(function(d){if(!photos(d).some(function(p){return p.id===id;}))throw Error('Photo not found');return selectVerified(request,id,self.delay);});});};
Controller.prototype.mattes=function(){return this.run(function(request){
    return request('get_matte_list').then(function(d){return {options:matteOptions(d)};});
});};
Controller.prototype.changeMatte=function(photo,matte){
    var self=this;
    if(!own(photo)||!validMatte(matte))return Promise.reject(Error('Choose a personal photo and a supported matte'));
    return this.run(function(request){
        var response='no response',submitted='not sent';
        function read(){return request('get_content_list',{category_id:CATEGORY}).then(photos);}
        function displayMatte(v){return validMatte(v)?v:'unknown';}
        function verify(attempt){return self.delay(1000).then(read).then(function(list){
            var selected=list.find(function(p){return p.id===photo;});
            if(selected&&selected.matte===matte)return {ok:true,photo:photo,matte:matte,photos:list};
            if(attempt<2)return verify(attempt+1);
            var general=displayMatte(selected&&selected.matte);
            return request('get_content_matte_list',{category_id:CATEGORY}).then(function(d){
                return matteListValue(d,photo);
            }).then(function(v){return {value:v,note:v?displayMatte(v.matte):'photo not in list'};},function(e){
                if(/cancelled|not confirmed awake|channel closed|host disconnected/.test(e.message))throw e;
                return {value:null,note:/timed out/.test(e.message)?'timeout':/Samsung error -?[0-9]+/.test(e.message)?e.message.match(/Samsung error -?[0-9]+/)[0]:'unavailable'};
            }).then(function(result){
                if(selected&&result.value&&result.value.matte===matte){selected.matte=matte;if(result.value.portraitMatte)selected.portraitMatte=result.value.portraitMatte;return {ok:true,photo:photo,matte:matte,photos:list,verification:'content matte list'};}
                throw Error('Matte change could not be verified. Request: '+response+'; sent: '+submitted+'; photo list: '+general+'; matte list: '+result.note+'. Reload photos before trying again.');
            });
        });}
        return read().then(function(list){
            var selected=list.find(function(p){return p.id===photo;});
            if(!selected)throw Error('Photo not found');
            if(selected.matte===matte)return {ok:true,photo:photo,matte:matte,photos:list};
            return request('get_matte_list').then(function(d){
                var options=matteOptions(d);
                if(!options.some(function(o){return o.id===matte;}))throw Error('Matte not offered by this TV');
                var portrait=portraitFor(matte,selected,options);submitted=matte+' / '+portrait;
                return request('change_matte',{content_id:photo,matte_id:matte,portrait_matte_id:portrait}).then(function(d){
                    var ev=d&&d.event;response='reply '+(typeof ev==='string'&&/^[a-zA-Z_]{1,48}$/.test(ev)?ev:'unknown')+' (matte '+displayMatte(d&&d.matte_id)+')';
                }).catch(function(e){
                    if(/^Art request refused: change_matte/.test(e.message))throw Error(e.message+' [landscape='+matte+', portrait='+portrait+']');
                    throw e;
                });
            }).catch(function(e){if(!/Art request timed out: change_matte/.test(e.message))throw e;response='timeout';}).then(function(){return verify(0);});
        });
    });
};
// Destructive operations use a complete, unambiguous personal list, never a truncated UI list.
function deletionList(d){
    var a=parse(d.content_list);
    if(!Array.isArray(a)||a.length>500||a.some(function(p){return !p||!own(p.content_id)||p.category_id!==CATEGORY;}))throw Error('Cannot safely verify the personal photo list');
    var list=photos(d);
    if(list.some(function(p,i){return list.findIndex(function(q){return q.id===p.id;})!==i;}))throw Error('Ambiguous personal photo list');
    return list;
}
Controller.prototype.deletePhoto=function(id){
    var self=this;
    if(!own(id))return Promise.reject(Error('Only a single personal photo can be deleted'));
    if(this.deleting)return Promise.reject(Error('Photo deletion already in progress'));
    this.deleting=true;
    return this.run(function(request){
        var before;
        function read(){return request('get_content_list',{category_id:CATEGORY}).then(deletionList);}
        function verify(attempt){return self.delay(1000).then(read).then(function(list){
            if(before.some(function(p){return p.id!==id&&!list.some(function(q){return q.id===p.id;});}))throw Error('Other photos changed during deletion. Reload photos and check the list.');
            if(!list.some(function(p){return p.id===id;}))return {ok:true,photo:id,photos:list,verification:'fresh personal photo list'};
            if(attempt<2)return verify(attempt+1);
            throw Error('Deletion could not be verified. Reload photos before trying again.');
        });}
        return read().then(function(list){
            before=list;
            if(!list.some(function(p){return p.id===id;}))throw Error('Photo not found. Reload photos.');
            if(self.saved.enabled&&self.saved.photo===id)throw Error('Choose a different restoration photo or turn off restoration first');
            return request('get_current_artwork');
        }).then(function(d){
            var shown=d&&d.content_id;
            if(typeof shown!=='string'||!/^[-_A-Za-z0-9]{1,128}$/.test(shown))throw Error('Current artwork is unknown; no photo deleted');
            if(shown===id)throw Error('Show a different photo before deleting the current one');
            // A disabled, retained choice must not become a stale restoration target.
            if(self.saved.photo===id){
                atomic.write(fs,self.file+'.pre-delete',JSON.stringify(self.saved),{mode:384});
                var cleared={enabled:false,photo:''};
                atomic.write(fs,self.file,JSON.stringify(cleared),{mode:384});
                self.saved=cleared;
            }
            return request('delete_image_list',{content_id_list:[{content_id:id}]}).catch(function(e){
                if(!/Art request timed out: delete_image_list/.test(e.message))throw e;
                // The native write may have succeeded. Read back; never resend it.
            }).then(function(){return verify(0);}).catch(function(e){
                throw Error(e.message+' No automatic retry. Reload photos.');
            });
        });
    }).finally(function(){self.deleting=false;});
};
Controller.prototype.uploadPhoto=function(body,matte){
    var self=this,dimensions;matte=matte===undefined?'none':matte;
    if(!validMatte(matte))return Promise.reject(Error('Choose a supported upload matte'));
    try{dimensions=upload.jpeg(body);}catch(e){return Promise.reject(e);}
    return this.run(function(request){
        var before,portrait='none';
        function imported(p,list,verification){
            var actual=validMatte(p.matte)?p.matte:'unknown';
            return {ok:true,photo:p.id,photos:list,verification:verification,requestedMatte:matte,actualMatte:actual,matteVerified:actual===matte};
        }
        function read(){return request('get_content_list',{category_id:CATEGORY}).then(photos);}
        function verify(attempt){return self.delay(2000).then(read).then(function(list){
            var added=list.filter(function(p){return !before.some(function(old){return old.id===p.id;});});
            var matching=added.filter(function(p){return upload.matches(p,dimensions);});
            var reported=matching.filter(function(p){return request.uploadedIds().indexOf(p.id)>=0;});
            if(reported.length===1)return imported(reported[0],list,'image_added and list');
            if(added.length===1&&matching.length===1)return imported(matching[0],list,'new personal photo in list');
            if(attempt<2)return verify(attempt+1);
            throw Error('Upload could not be verified. Reload photos before trying again.');
        });}
        return request('get_artmode_status').then(function(d){
            if(d.value!=='on')throw Error('Enter Art Mode with the remote first');return read();
        }).then(function(list){before=list;if(list.length>=500)throw Error('Too many photos to safely verify an upload');
            if(matte==='none')return;
            return request('get_matte_list').then(function(d){
                var options=matteOptions(d);if(!options.some(function(o){return o.id===matte;}))throw Error('Upload matte not offered by this TV');
                portrait=portraitFor(matte,{},options);
            });
        }).then(function(){return request.uploadPhoto(body,matte,portrait);}).then(function(){return verify(0);});
    });
};
module.exports={matteOptions:matteOptions,matteListValue:matteListValue,portraitFor:portraitFor,matteRefusal:matteRefusal,upload:upload,Controller:Controller,Gate:Gate,Channel:Channel,config:config,photos:photos,settings:settings,localHost:localHost,maskedControl:maskedControl,hostClient:hostClient,nativeState:nativeState,NATIVE_READ:NATIVE_READ,selectVerified:selectVerified,shownEvent:shownEvent,MSF_READ:MSF_READ,msfInfo:msfInfo,msfTerminate:msfTerminate,missingHost:missingHost};
