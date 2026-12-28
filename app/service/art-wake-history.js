'use strict';
// Local opt-in sleep provenance, never a generic persisted armed gate.
var fs=require('fs'),path=require('path');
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
History.prototype.consume=function(){
 if(!this.eligible())return false;
 this.data.checkpoint=null;return this.event('Night sleep checkpoint consumed; one recovery after TV reboot');
};
function bootId(){try{return fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()||null;}catch(e){return null;}}
module.exports={History:History,bootId:bootId};
