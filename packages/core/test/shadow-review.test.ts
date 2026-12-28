import { it } from 'vitest';
import { receive } from '../src/shadow-review.js';
const base={project:'demo',repo:'org/repo',task:'demo1',attempt:'a1',fence:1,head:'a'.repeat(40)};
const s={...base,active:true,author:'AGY',reviewer:'Codex',phase:'open',last:'-',seen:{},validated:['r2']};
const a={...base,v:1,id:'m1',kind:'offer',from:'AGY',to:'Codex',parent:'-',receipt:'r1'};
const b={...a,id:'m2',kind:'ack',from:'Codex',to:'AGY',parent:'m1',receipt:'-'};
const c={...b,id:'m3',kind:'verified',parent:'m2',receipt:'r2'};
const evidence={id:'r2',subject:'Codex',binding:base,digest:'d'.repeat(64),actualDigest:'d'.repeat(64),
 run:'run-1',start:1,end:2,exit:0,outcome:'pass',gates:{g:'pass'}};
function review(state,msg,actor,patch={}) {
 const principal=agent=>({agent,subject:agent,project:base.project,repo:base.repo,revoked:false});
 return receive(state,{from:msg.from,to:msg.to,repository_id:base.repo,task_id:base.task,body:JSON.stringify(msg)},
 {sender:principal(actor),recipient:principal(msg.to),required:['g'],now:3,evidence,...patch});
}
const x=review(s,a,'AGY').state,y=review(x,b,'Codex').state;
const cases=[[s,a,'sent'],[x,b,'received'],[y,c,'candidate'],[y,{...c,kind:'blocked'},'hold'],
[x,a,'duplicate'],[x,{...a,receipt:'r3'},'collision'],[s,b,'order'],[y,{...c,receipt:'r3'},'unverified'],
[s,{...a,fence:2},'stale'],[s,{...a,project:'other'},'stale'],[s,{...a,extra:1},'schema'],
[s,a,'identity','Codex'],[{...s,active:false},a,'order'],[s,{...a,to:'all'},'route'],
[y,{...c,head:'b'.repeat(40)},'stale'],[y,{...c,parent:'m1'},'order']];

for(const bad of [{exit:1},{outcome:'skipped'},{actualDigest:'e'.repeat(64)},{subject:'AGY'},
 {binding:{...base,head:'b'.repeat(40)}},{gates:{}},{end:4},{gates:{g:'fail'}}])
 cases.push([y,c,'unverified','Codex',{evidence:{...evidence,...bad}}]);
cases.push([s,{...a,v:2},'schema'],[s,{...a,id:'-'},'schema'],
 [s,{...a,receipt:'x'.repeat(65537)},'schema'],[y,c,'unverified','Codex',{required:[]}]);
for(const [i,[state,msg,want,actor,patch]] of cases.entries()){
 it('shadow '+i+' '+want,()=>{
  const got=review(state,msg,actor||msg.from,patch).decision;
  if(got!==want) throw Error(got+' expected '+want);
 });
}