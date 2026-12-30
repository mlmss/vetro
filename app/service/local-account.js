'use strict';
// Explicit, TV-local setting only. No account data, server requests, boot writes or power commands.
var fs=require('fs'),path=require('path');
var KEYS=['db/sso/disable_enforcelogin','db/comss/enforcelogin'];
var GET=KEYS.map(function(k){return '/usr/bin/buxton2ctl get system '+k;}).join(' && ');
var TARGET={disableEnforceLogin:true,enforceLogin:0};
var KNOWN_PRIOR={disableEnforceLogin:false,enforceLogin:1};
function valid(v){return !!v&&typeof v.disableEnforceLogin==='boolean'&&(v.enforceLogin===0||v.enforceLogin===1);}
function same(a,b){return valid(a)&&valid(b)&&a.disableEnforceLogin===b.disableEnforceLogin&&a.enforceLogin===b.enforceLogin;}
function quote(s){return "'"+String(s).replace(/'/g,"'\\''")+"'";}
function decode(r){
 if(!r||r.timed_out||r.exit_code!==0)throw Error('Could not read both native login settings');
 var lines=String(r.stdout||'').trim().split(/\r?\n/);
 var a=lines.length===2&&/^\[system\] db\/sso\/disable_enforcelogin = (?:Bool|Boolean): (True|False)$/i.exec(lines[0]);
 var b=lines.length===2&&/^\[system\] db\/comss\/enforcelogin = Int32: ([01])$/.exec(lines[1]);
 if(!a||!b)throw Error('Native login setting type or value not supported on this TV');
 return {values:{disableEnforceLogin:a[1].toLowerCase()==='true',enforceLogin:Number(b[1])},lines:lines};
}
function syncDir(file){var fd=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function readBackup(file){
 var text;
 try{text=fs.readFileSync(file,'utf8');}catch(e){if(e.code==='ENOENT')return null;throw Error('Login settings backup could not be read');}
 var b;
 try{b=JSON.parse(text);}catch(e){throw Error('Login settings backup is invalid; no changes allowed');}
 if(!b||b.version!==1||!valid(b.original)||(b.source!=='observed'&&b.source!=='adopted')||(b.source==='adopted'&&!same(b.original,KNOWN_PRIOR)))throw Error('Login settings backup is invalid; no changes allowed');
 return b;
}
function saveBackup(file,b){
 // Exclusive creation is deliberate: never replace an existing original.
 var fd=fs.openSync(file,'wx',384);
 try{fs.writeFileSync(fd,JSON.stringify(b)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 syncDir(file);
}
function status(s,b){
 return {values:s.values,enabled:same(s.values,TARGET),backup:b?{original:b.original,source:b.source}:null};
}
function writeCommand(s,want){
 var commands=[
  '[ "$(/usr/bin/buxton2ctl get memory memory/pm/state)" = "[memory] memory/pm/state = Int32: 1" ] || exit 3',
  '[ "$(/usr/bin/buxton2ctl get system '+KEYS[0]+')" = '+quote(s.lines[0])+' ] || exit 4',
  '[ "$(/usr/bin/buxton2ctl get system '+KEYS[1]+')" = '+quote(s.lines[1])+' ] || exit 4'
 ];
 if(s.values.disableEnforceLogin!==want.disableEnforceLogin)commands.push('/usr/bin/buxton2ctl set-bool system '+KEYS[0]+' '+(want.disableEnforceLogin?'1':'0')+' || exit 5');
 if(s.values.enforceLogin!==want.enforceLogin)commands.push('/usr/bin/buxton2ctl set-int32 system '+KEYS[1]+' '+want.enforceLogin+' || exit 5');
 return commands.join('\n');
}
function Controller(opts){this.execute=opts.execute;this.file=opts.file;this.available=opts.available||function(){return true;};this.busy=false;}
Controller.prototype.run=function(p){
 var self=this;
 if(!p||['inspect','enable','restore','adopt'].indexOf(p.action)===-1)return Promise.reject(Error('Invalid login settings action'));
 if(p.action!=='inspect'&&(p.confirmed!==true||!valid(p.expected)))return Promise.reject(Error('Read settings and explicitly confirm the change'));
 if(this.busy||!this.available())return Promise.reject(Error('Root unavailable or login settings busy'));
 this.busy=true;
 return Promise.resolve().then(function(){
  var b=readBackup(self.file);
  return Promise.resolve(self.execute(GET,5000)).then(function(r){
   var s=decode(r);
   if(p.action==='inspect')return status(s,b);
   if(!same(s.values,p.expected))throw Error('Login settings changed; read again before applying');
   if(p.action==='adopt'){
    if(b||!same(s.values,TARGET)||p.knownPriorConfirmed!==true)throw Error('Adoption requires already changed settings and explicitly verified original values');
    b={version:1,source:'adopted',original:KNOWN_PRIOR};saveBackup(self.file,b);
    return status(s,b);
   }
   if(p.action==='enable'){
    if(!b){
     if(same(s.values,TARGET))throw Error('Already changed outside Vetro; original settings must not be guessed');
     b={version:1,source:'observed',original:s.values};saveBackup(self.file,b);
    }
   }else if(!b)throw Error('No saved original settings to restore');
   var want=p.action==='enable'?TARGET:b.original;
   function finish(after){
    if(!same(after.values,want))throw Error('Change not verified; saved original retained. Read settings before retrying or restoring.');
    if(p.action==='restore'){
     fs.unlinkSync(self.file);syncDir(self.file);b=null;
    }
    return status(after,b);
   }
   if(same(s.values,want))return finish(s);
   if(!self.available())throw Error('Root unavailable; saved original retained');
   return Promise.resolve(self.execute(writeCommand(s,want),8000)).then(function(w){
    if(!w||w.timed_out||w.exit_code!==0)throw Error('Change refused, failed or uncertain; saved original retained. Turn the TV on and read settings before retrying or restoring.');
    return Promise.resolve(self.execute(GET,5000)).then(function(r2){return finish(decode(r2));});
   });
  });
 }).finally(function(){self.busy=false;});
};
module.exports={Controller:Controller,decode:decode,writeCommand:writeCommand};
