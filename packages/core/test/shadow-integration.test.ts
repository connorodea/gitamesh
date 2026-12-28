import {it,expect} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {journal} from '../../../scripts/shadow-journal.mjs';
import {bind,outbound,inbox,projection,gate} from '../../../scripts/shadow-adapters.mjs';

for(const project of ['alpha','beta']){
 const profile={project,repo:'org/'+project,task:'demo',head:'a'.repeat(40),author:'AGY',reviewer:'Codex'};
 const agent=agent=>({agent,subject:agent,revoked:false,project,repo:profile.repo});
 const tasks=[{id:'demo',repository_id:profile.repo,head:profile.head,owner:'AGY',active:true,attempt:'a1',fence:1}];
 const s=bind(profile,tasks,agent('AGY'));
 const offer=outbound(s,'AGY','offer','m1','-','e1');
 const ack=outbound(s,'Codex','ack','m2','m1','-');
 const ctx={sender:agent('AGY'),recipient:agent('Codex'),required:['g'],now:1};
 it(project+' scoped adapter',()=>{
  expect(inbox(s,'Codex',[offer,ack,{...offer,to:'all'}])).toEqual([offer]);
  expect(()=>bind(profile,[...tasks,...tasks],agent('AGY'))).toThrow();
  expect(()=>bind(profile,tasks,{...agent('AGY'),revoked:true})).toThrow();
  expect(()=>outbound(s,'AGY','verified','x','m1','e')).toThrow();
 });
 it(project+' projection',()=>{
  const row={...profile,revision:'r',seq:0,note:'human'};
  const e={...s,phase:'sent',seq:1};
  const p=projection([row],s,'r',e);
  expect(p.fields).toEqual({seq:1,phase:'sent'});
  expect(projection([{...row,...p.fields}],s,'r',e).action).toBe('noop');
  expect(projection([row],s,'other',e).action).toBe('conflict');
  expect(projection([row],s,'r',{...e,phase:'=1'}).action).toBe('conflict');
  expect(gate([]).missing.length).toBe(42);
 });
 it(project+' transaction fault, restart and redrive',()=>{
  const dir=mkdtempSync(join(tmpdir(),'gm-shadow-'));
  const file=join(dir,'pilot.db');
  let db=journal(file);
  try{
   expect(()=>db.accept(s,offer,ctx,()=>{throw Error('fault')})).toThrow('fault');
   expect(db.pending(s,0)).toEqual([]);
   expect(db.accept(s,offer,ctx)).toBe('sent');
   db.close(); db=journal(file);
   expect(db.accept(s,offer,ctx)).toBe('duplicate');
   expect(db.accept(s,ack,{...ctx,sender:ctx.recipient,recipient:ctx.sender})).toBe('received');
   let now=0;
   for(let i=0;i<6;i++){
    const [row]=db.pending(s,now);
    expect(row.mid).toBe('m1');
    expect(db.settle(s,row,false,now)).toBe(i===5?'dead':'pending');
    now+=700000;
   }
   expect(db.redrive(s,'m1')).toBe(true);
   expect(db.redrive(s,'m1')).toBe(false);
   expect(db.settle(s,db.pending(s,now)[0],true,now)).toBe('done');
   expect(db.pending(s,now)[0].mid).toBe('m2');
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
 });
}