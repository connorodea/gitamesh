// Node 24. Local synthetic rehearsal only, no daemon or external writes.
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { bind, outbound, inbox, gate } from './shadow-adapters.mjs';
import { journal } from './shadow-journal.mjs';

const [, , root, register] = process.argv;
if (!root || !register) throw Error('Usage: node scripts/shadow-rehearse.mjs checkout profile.json');
const readHead = () => execFileSync('git',['-C',root,'rev-parse','--verify','HEAD^{commit}'],{encoding:'utf8'}).trim();
const profile=JSON.parse(readFileSync(register,'utf8'));
for(const key of ['project','repo','task','author','reviewer']){
 if(typeof profile[key]!=='string' || !/^[a-zA-Z0-9_./-]{1,96}$/.test(profile[key])) throw Error(key);
}
const head=readHead();
const {project,repo,task,author,reviewer}=profile;
assert.notEqual(author,reviewer);
const person=agent=>({agent,subject:agent,repo,project,revoked:false});
const dir=mkdtempSync(join(tmpdir(),'gitamesh-shadow-'));
const path=join(dir,'journal.sqlite');
let db=journal(path);
try {
 for(let i=1;i<=100;i++){
  const item={repository_id:repo,id:task,owner:author,head,active:true,attempt:'demo'+i,fence:i};
  const s=bind({project,repo,task,author,reviewer,head},[item],person(author));
  const ctx={sender:person(author),recipient:person(reviewer),required:['demo'],now:Date.now()};
  const reverse={...ctx,sender:ctx.recipient,recipient:ctx.sender};
  const offer=outbound(s,author,'offer','offer'+i,'-','demo'+i);
  const ack=outbound(s,reviewer,'ack','ack'+i,'offer'+i,'-');
  const block=outbound(s,reviewer,'blocked','block'+i,'ack'+i,'no-independent-run');
  assert.equal(db.accept(s,offer,ctx),'sent');
  if(i%5===0){db.close();db=journal(path);}
  assert.equal(db.accept(s,inbox(s,reviewer,[offer,ack])[0],ctx),'duplicate');
  assert.equal(db.accept(s,ack,reverse),'received');
  assert.equal(db.accept({...s,head:'f'.repeat(40)===head?'e'.repeat(40):'f'.repeat(40)},block,reverse),'stale');
  assert.equal(db.accept(s,block,reverse),'hold');
 }
 assert.equal(readHead(),head);
 console.log(JSON.stringify({synthetic:true,head,blocked:100,reopens:20,release:gate([])}));
} finally {db.close();rmSync(dir,{recursive:true,force:true});}
