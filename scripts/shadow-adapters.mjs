// Pure adapter functions. No network, shell or write permission.
export function bind(profile,tasks,agent){
 const matches=tasks.filter(t=>t.repository_id===profile.repo && t.id===profile.task);
 if(matches.length!==1 || !agent?.subject || agent.revoked!==false ||
    agent.project!==profile.project || agent.repo!==profile.repo ||
    ![profile.author,profile.reviewer].includes(agent.agent)) throw Error('binding');
 const t=matches[0];
 if(t.owner!==profile.author || !t.active || !t.attempt || !Number.isSafeInteger(t.fence) ||
    t.fence<1 || t.head!==profile.head || !/^[a-f0-9]{40}$/.test(t.head)) throw Error('stale');
 return {...profile,attempt:t.attempt,fence:t.fence,active:true};
}
export function outbound(s,actor,kind,id,parent,receipt){
 const offer=kind==='offer';
 if(!['offer','ack','verified','blocked'].includes(kind) ||
    actor!==(offer?s.author:s.reviewer) || !s.active || !id || !parent || !receipt ||
    offer!==(parent==='-') || (kind==='ack')!==(receipt==='-')) throw Error('route');
 const {project,repo,task,attempt,fence,head}=s;
 const to=offer?s.reviewer:s.author;
 return {from:actor,to,repository_id:repo,task_id:task,
   body:JSON.stringify({v:1,project,repo,task,attempt,fence,head,id,kind,from:actor,to,parent,receipt})};
}
export function inbox(s,agent,messages){
 const peer=agent===s.author?s.reviewer:agent===s.reviewer?s.author:null;
 if(!peer) throw Error('identity');
 return messages.filter(m=>m.to===agent && m.from===peer &&
   m.repository_id===s.repo && m.task_id===s.task);
}
// Plan only. The writer must recheck the revision before applying a patch.
export function projection(rows,s,revision,event){
 const matches=rows.filter(r=>r.project===s.project && r.repo===s.repo && r.task===s.task);
 if(matches.length!==1 || !s.active || event.head!==s.head ||
    event.attempt!==s.attempt || event.fence!==s.fence ||
    !['sent','received','candidate','hold'].includes(event.phase) ||
    !Number.isSafeInteger(event.seq) || event.seq<1) return {action:'conflict'};
 const [row]=matches;
 if(row.seq===event.seq && row.phase===event.phase) return {action:'noop'};
 if(!revision || row.revision!==revision || row.seq>=event.seq) return {action:'conflict'};
 return {action:'patch',revision,fields:{seq:event.seq,phase:event.phase}};
}
export function gate(records){
 const missing=[];
 for(let i=1;i<=14;i++) for(let j=1;j<=3;j++){
  const id='GM-CP-'+String(i).padStart(2,'0')+'.0'+j;
  const rows=records.filter(r=>r.id===id);
  if(rows.length!==1 || rows[0].status!=='pass' || !rows[0].trustedReceipt) missing.push(id);
 }
 return {missing,status:missing.length?'HOLD':'AWAIT_HUMAN_REVIEW'};
}
