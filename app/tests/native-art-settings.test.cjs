'use strict';
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
const {Settings,rows,isAwake,validValue}=require('../service/native-art-settings');
const awake='[memory] memory/appfw/current_fullscreen_appid = String: org.tizen.art-app\n[memory] memory/system/source_type = Int32: -1\n[memory] memory/pm/state = Int32: 1';
assert(isAwake(awake));assert(!isAwake(awake.replace('Int32: 1','Int32: 4')));assert(!isAwake(awake.replace('org.tizen.art-app','com.samsung.tv.csfs')));
assert(!validValue('__proto__','1'));assert(!validValue('night_mode','on'));assert(!validValue('brightness','11'));
const current={brightness:'1',color_temperature:'0',motion_sensitivity:'3',motion_timer:'5',brightness_sensor_setting:'on'};
function reply(){return {data:JSON.stringify([{item:'brightness',value:current.brightness,min:0,max:10},{item:'color_temperature',value:current.color_temperature,min:-5,max:5},{item:'motion_sensitivity',value:current.motion_sensitivity,min:1,max:3},{item:'motion_timer',value:current.motion_timer,valid_values:'["off","5","15","30"]'},{item:'brightness_sensor_setting',value:current.brightness_sensor_setting}])};}
assert.equal(rows(reply()).length,5);assert(!rows(reply()).find(x=>x.item==='motion_timer').values.includes('240'));
assert(!rows({data:'[{"item":"brightness","value":"1","min":-999,"max":999}]'})[0].values.includes('11'));
assert(!rows({data:'[{"item":"brightness","value":"1"}]'})[0].writable);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-native-art-')),file=path.join(dir,'backup.json');
let calls=[],closed=0,opens=0,allow=true,apply=true;
const controller=new Settings({file,readNative:()=>Promise.resolve(allow?awake:awake.replace('Int32: 1','Int32: 4')),delay:()=>Promise.resolve(),make:()=>{opens++;return {wait:Promise.resolve(),close:()=>closed++,request:(name,p)=>{calls.push(name);if(name==='get_artmode_settings')return Promise.resolve(reply());assert(fs.existsSync(file),'backup before write');if(apply)current[name.slice(4)]=p.value;return Promise.resolve({});}}}});
const change=(item,expected,value)=>controller.change('127.0.0.1',8199,{item,expected,value,confirmed:true});
(async()=>{
 assert.equal(opens,0);
 const old=await controller.inspect('',8199);assert.equal(old.settings.length,5);assert.equal(closed,1);
 await assert.rejects(change('motion_timer','5','240'),/not supported/);
 await assert.rejects(change('motion_timer','15','30'),/changed/);
 for(const [item,oldValue,newValue] of [['motion_timer','5','15'],['brightness','1','2'],['color_temperature','0','-1'],['motion_sensitivity','3','2'],['brightness_sensor_setting','on','off']]){
   const r=await change(item,oldValue,newValue);assert(r.changed);assert.equal(r.backup[item].original,oldValue);
   const rev=await change(item,newValue,oldValue);assert.equal(rev.backup[item].original,oldValue);assert.equal(rev.backup[item].previous,newValue);
 }
 apply=false;await assert.rejects(change('brightness','1','2'),/not confirmed/);assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).brightness.previous,'1');
 allow=false;let before=opens;await assert.rejects(controller.inspect('',8199),/Enter Art Mode/);assert.equal(opens,before);assert.equal(closed,opens);
 assert(calls.every(c=>c==='get_artmode_settings'||c.startsWith('set_')));
 console.log('Native Art settings tests passed');fs.rmSync(dir,{recursive:true,force:true});
})().catch(e=>{console.error(e);process.exitCode=1;});
