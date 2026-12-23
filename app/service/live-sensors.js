'use strict';
// Manual, finite native sensor experiment. No timers, boot hooks or config writes in this service.
var fs=require('fs'),path=require('path'),dotnet=require('./dotnet.js');
function quote(s){return "'"+String(s).replace(/'/g,"'\\''")+"'";}
function int(v,lo,hi){return typeof v==='number'&&Number.isInteger(v)&&v>=lo&&v<=hi;}
function selection(p){return p&&p.action==='sample'&&p.confirmed===true&&int(p.type,0,2147483647)&&int(p.index,0,255);}
function parseOutput(s,mode){
    var lines=String(s||'').trim().split(/\r?\n/),v;
    for(var i=lines.length-1;i>=0;i--){try{var o=JSON.parse(lines[i]);if(o&&o.mode===mode){v=o;break;}}catch(e){}}
    if(!v)throw Error('Sensor helper produced no complete result');
    if(mode==='list'&&(!Array.isArray(v.sensors)||v.sensors.length>256))throw Error('Invalid sensor inventory');
    if(mode==='sample'&&(!Array.isArray(v.samples)||v.samples.length>160||!v.cleanup))throw Error('Invalid sensor sample');
    return v;
}
function Probe(opts){this.execute=opts.execute;this.file=opts.file||path.join(__dirname,'..','native','SensorProbe.dll');this.host=opts.host||dotnet.command;this.exists=opts.exists||fs.existsSync;this.busy=false;}
Probe.prototype.run=function(p){
    var self=this,mode=p&&p.action;if(mode!=='list'&&!selection(p))return Promise.reject(Error('Invalid or unconfirmed sensor measurement'));
    if(this.busy)return Promise.reject(Error('Sensor diagnostic already running'));
    if(!this.exists(this.file))return Promise.reject(Error('Sensor diagnostic helper not packaged'));
    this.busy=true;
    var args=mode==='list'?'list':'sample '+p.type+' '+p.index;
    return Promise.resolve().then(function(){
        var cmd='DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0 '+self.host()+' '+quote(self.file)+' '+args;
        return self.execute(cmd,mode==='list'?8000:42000);
    }).then(function(r){
        if(!r||r.timed_out||r.exit_code!==0)throw Error('Sensor helper failed'+(r&&r.timed_out?' (timeout)':r&&r.exit_code!==undefined?' (exit '+r.exit_code+')':'')+': '+String(r&&r.stderr||'').slice(0,400));
        return parseOutput(r.stdout,mode);
    }).finally(function(){self.busy=false;});
};
module.exports={Probe:Probe,selection:selection,parseOutput:parseOutput};
