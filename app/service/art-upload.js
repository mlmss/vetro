'use strict';
// Local Samsung D2D import; no filesystem writes or network destination from the browser.
var crypto=require('crypto'),net=require('net'),tls=require('tls');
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
function prepare(body,id,connectionId){
    var date=new Date().toISOString().slice(0,19).replace(/-/g,':').replace('T',' ');
    return {request_id:id,file_type:'jpg',file_size:body.length,image_date:date,matte_id:'none',portrait_matte_id:'none',conn_info:{d2d_mode:'socket',connection_id:connectionId,id:id}};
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
function matches(p,d){return (Number(p.width)===d.width&&Number(p.height)===d.height)||(Number(p.width)===d.height&&Number(p.height)===d.width);}
module.exports={MAX_BYTES:MAX_BYTES,jpeg:jpeg,newId:newId,prepare:prepare,endpoint:endpoint,header:header,transfer:transfer,matches:matches};
