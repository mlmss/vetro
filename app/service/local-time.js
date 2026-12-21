'use strict';
// Read-only SNTP diagnostic. It never sets the clock, changes DNS or stops a service.
var dgram=require('dgram');
var NTP_EPOCH=2208988800, ERA=4294967296;
var TIMEOUT_MS=4000, COOLDOWN_MS=5000;
function validate(server){
    if(typeof server!=='string'||!/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(server))throw Error('Enter a private IPv4 time server address');
    var a=server.split('.').map(Number);
    if(a.some(function(x){return x>255;})||!(a[0]===10||a[0]===172&&a[1]>=16&&a[1]<=31||a[0]===192&&a[1]===168)||a[3]===0||a[3]===255)throw Error('Enter a private IPv4 time server address');
    return server;
}
function writeStamp(buf,at,ms){
    var sec=Math.floor(ms/1000)+NTP_EPOCH;
    buf.writeUInt32BE(sec>>>0,at);
    buf.writeUInt32BE(Math.floor((ms-Math.floor(ms/1000)*1000)/1000*ERA)>>>0,at+4);
}
function readStamp(buf,at,referenceMs){
    var sec=buf.readUInt32BE(at), frac=buf.readUInt32BE(at+4);
    if(!sec&&!frac)throw Error('Time server returned an empty timestamp');
    // Choose the NTP era closest to the TV clock (including the 2036 rollover).
    var local=referenceMs/1000+NTP_EPOCH;
    sec+=Math.round((local-sec)/ERA)*ERA;
    return (sec-NTP_EPOCH+frac/ERA)*1000;
}
function request(t1){
    var b=Buffer.alloc(48);
    b[0]=0x23; // LI=0, version 4, client mode
    writeStamp(b,40,t1);
    return b;
}
function parseReply(b,req,t1,t4){
    if(!Buffer.isBuffer(b)||b.length<48)throw Error('Short NTP response');
    var mode=b[0]&7, version=(b[0]>>3)&7, leap=b[0]>>6, stratum=b[1];
    if(mode!==4||(version!==3&&version!==4))throw Error('Not an NTP server response');
    if(!b.slice(24,32).equals(req.slice(40,48)))throw Error('NTP response does not match request');
    if(leap===3||stratum<1||stratum>15)throw Error('NTP server is unsynchronised or refuses requests (stratum '+stratum+')');
    var t2=readStamp(b,32,t4),t3=readStamp(b,40,t4);
    if(t3<t2||t4<t1)throw Error('Inconsistent NTP timestamps');
    var roundTrip=t4-t1-(t3-t2),offset=((t2-t1)+(t3-t4))/2;
    if(roundTrip< -5||roundTrip>TIMEOUT_MS+1000)throw Error('Implausible NTP delay');
    return {stratum:stratum,version:version,leap:leap,offsetMs:Math.round(offset*1000)/1000,
        roundTripMs:Math.round(Math.max(0,roundTrip)*1000)/1000,
        tvTimeUtc:new Date(t4).toISOString(),estimatedServerTimeUtc:new Date(t4+offset).toISOString()};
}
function query(server,opts){
    try{server=validate(server);}catch(e){return Promise.reject(e);}
    opts=opts||{};
    var socketFactory=opts.socketFactory||function(){return dgram.createSocket('udp4');};
    var now=opts.now||Date.now;
    var timeout=opts.timeoutMs||TIMEOUT_MS;
    return new Promise(function(resolve,reject){
        var s,timer,settled=false,t1,req,mono;
        function done(e,value){
            if(settled)return;settled=true;clearTimeout(timer);
            if(s){try{s.close();}catch(_){}}
            if(e)reject(e);else resolve(value);
        }
        try{
            s=socketFactory();
            s.on('error',function(e){done(e);});
            s.on('message',function(b,from){
                if(!from||from.address!==server||from.port!==123)return;
                var t4=now(), elapsed=process.hrtime(mono);
                // Discard a sample if the local wall clock jumped during the request.
                if(!opts.now&&Math.abs(t4-t1-(elapsed[0]*1000+elapsed[1]/1000000))>1000)return done(Error('TV clock changed during probe'));
                try{
                    var result=parseReply(b,req,t1,t4);
                    result.server=server;result.readOnly=true;
                    done(null,result);
                }catch(e){done(e);}
            });
            timer=setTimeout(function(){done(Error('No valid NTP response within '+timeout+' ms'));},timeout);
            t1=now();mono=process.hrtime();req=request(t1);
            s.send(req,0,req.length,123,server,function(e){if(e)done(e);});
        }catch(e){done(e);}
    });
}
function Probe(options){this.options=options||{};this.busy=false;this.last=null;}
Probe.prototype.run=function(server){
    var self=this;
    try{validate(server);}catch(e){return Promise.reject(e);}
    var now=Date.now();
    if(this.busy||this.last!==null&&now>=this.last&&now-this.last<COOLDOWN_MS)return Promise.reject(Error('Wait five seconds before another time probe'));
    this.busy=true;this.last=now;
    return query(server,this.options).then(function(r){self.busy=false;return r;},function(e){self.busy=false;throw e;});
};
module.exports={Probe:Probe,validate:validate,query:query,request:request,parseReply:parseReply,writeStamp:writeStamp,readStamp:readStamp};
