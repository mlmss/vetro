'use strict';
const assert=require('assert'),EventEmitter=require('events');
const {Probe,query,request,parseReply,validate,readStamp,writeStamp}=require('../service/local-time.js');
const server='10.77.0.1',base=Date.UTC(2026,0,1);
function response(req,t2,t3){
    const b=Buffer.alloc(48);b[0]=0x24;b[1]=3;req.copy(b,24,40,48);
    writeStamp(b,32,t2);writeStamp(b,40,t3);return b;
}
function socketFactory(type){
    return function(){
        const s=new EventEmitter();
        s.close=()=>{};
        s.send=(req,off,len,port,address,cb)=>{
            assert.equal(address,server);assert.equal(port,123);assert.equal(len,48);
            cb(null);
            if(type==='timeout')return;
            const b=response(req,base+20,base+21);
            if(type==='bad-origin')b[25]^=1;
            if(type==='unsync')b[0]=0xe4;
            if(type==='wrong-address')return setImmediate(()=>s.emit('message',b,{address:'10.77.0.2',port:123}));
            setImmediate(()=>s.emit('message',b,{address:server,port:123}));
        };
        return s;
    };
}
function options(type){let n=0;return {socketFactory:socketFactory(type),now:()=>base+(n++?30:0),timeoutMs:40};}
(async()=>{
    for(const bad of ['8.8.8.8','1.1.1.1','10.1.2.3;hi','::1','192.168.1.256',''])assert.throws(()=>validate(bad));
    assert.equal(validate(server),server);
    const q=request(base),b=response(q,base+20,base+21);
    assert.equal(q[0],0x23);
    const p=parseReply(b,q,base,base+30);
    assert(Math.abs(p.offsetMs-5.5)<0.002);assert(Math.abs(p.roundTripMs-29)<0.002);
    const rollover=Date.UTC(2040,0,1);const t=Buffer.alloc(8);writeStamp(t,0,rollover);
    assert(Math.abs(readStamp(t,0,rollover)-rollover)<1);
    const rr=await query(server,options('ok'));assert(rr.readOnly);assert.equal(rr.server,server);assert.equal(rr.stratum,3);
    await assert.rejects(query(server,options('bad-origin')),/does not match/);
    await assert.rejects(query(server,options('unsync')),/unsynchronised/);
    await assert.rejects(query(server,options('wrong-address')),/No valid/);
    await assert.rejects(query(server,options('timeout')),/No valid/);
    const probe=new Probe(options('ok'));await probe.run(server);await assert.rejects(probe.run(server),/five seconds/);
    console.log('PASS local NTP: private IPv4 validation, timestamp exchange, era rollover, offset/delay, origin/stratum checks, source, timeout, throttling (simulated)');
})().catch(e=>{console.error(e);process.exitCode=1;});
