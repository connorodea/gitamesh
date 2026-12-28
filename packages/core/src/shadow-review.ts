export interface Binding {
  project:string; repo:string; task:string; attempt:string; fence:number; head:string;
}
export interface Snapshot extends Binding {
  author:string; reviewer:string; active:boolean; phase:string; last:string;
  seen:Record<string,string>; validated:readonly string[];
}
export interface Principal {
  agent:string; subject:string; project:string; repo:string; revoked:boolean;
}
export interface Context {
  sender:Principal; recipient:Principal; required:readonly string[]; now:number;
  // Must come from authenticated provider lookup, never the message.
  evidence?: {id:string; subject:string; binding:Binding; digest:string; actualDigest:string;
    run:string; start:number; end:number; exit:number; outcome:string; gates:Record<string,string>};
}
type Fields = Record<string,string>;
function review(s:Snapshot,m:Record<string,unknown>,auth:string) {
  // Pure shadow reducer. Caller supplies trusted task snapshot and authenticated principal.
  const deny = reason => ({decision:reason,state:s});
  if (!m || typeof m!=='object' || Array.isArray(m)) return deny('schema');
  const keys='v project repo task attempt fence head id kind from to parent receipt'.split(' ');
  if(Object.keys(m).length!==keys.length || keys.some(k=>!Object.hasOwn(m,k)) ||
     m.v!==1 || !Number.isSafeInteger(m.fence) || typeof m.fence!=='number' || m.fence<1 ||
     !/^[0-9a-f]{40}$/.test(String(m.head)) ||
     keys.slice(2).concat('project').filter(k=>k!=='fence').some(k=>
       typeof m[k]!=='string'|| (m[k]==='-' && !['parent','receipt'].includes(k)) || !/^[A-Za-z0-9_./-]{1,128}$/.test(String(m[k])))) return deny('schema');
  if(auth!==m.from || m.from===m.to || s.author===s.reviewer) return deny('identity');
  if(['project','repo','task','attempt','fence','head'].some(k=>m[k]!==s[k as keyof Binding])) return deny('stale');
  const {id,kind,receipt}=m as Fields;
  if(!id || !kind || !receipt) return deny('schema');
  const digest=JSON.stringify(keys.map(k=>m[k]));
  if(!s.active) return deny('order');
  if(Object.hasOwn(s.seen,id)) return deny(s.seen[id]===digest?'duplicate':'collision');
  const offer=kind==='offer';
  if(m.from!==(offer?s.author:s.reviewer)||m.to!==(offer?s.reviewer:s.author)) return deny('route');
  if(m.parent!==s.last || id==='-' ||
     !(({open:['offer'],sent:['ack'],received:['verified','blocked']} as Record<string,string[]>)[s.phase]||[]).includes(kind))
    return deny('order');
  if((kind==='ack')!==(receipt==='-')) return deny('receipt');
  if(kind==='verified' && !s.validated.includes(receipt)) return deny('unverified');
  const phase=({offer:'sent',ack:'received',verified:'candidate',blocked:'hold'} as Fields)[kind]!;
  return {decision:phase,state:{...s,phase,last:id,seen:{...s.seen,[id]:digest}}};
}

/** Shadow only. No claim, release, remote ACK or provider calls. */
export function receive(s:Snapshot, wire:Record<string,unknown>, ctx:Context) {
  const reject = (decision:string) => ({decision,state:s});
  const {sender:a,recipient:b,evidence:e}=ctx;
  if ([a,b].some(p=>p.revoked!==false || !p.subject || p.project!==s.project || p.repo!==s.repo)
      || a.subject===b.subject || a.agent!==wire.from || b.agent!==wire.to)
    return reject('identity');
  if(wire.repository_id!==s.repo || wire.task_id!==s.task) return reject('stale');
  if(typeof wire.body!=='string' || wire.body.length>65536) return reject('schema');
  let m;
  try { m=JSON.parse(wire.body); } catch { return reject('schema'); }
  if(!m || m.from!==wire.from || m.to!==wire.to) return reject('route');
  const valid=e && e.id===m.receipt && e.subject===a.subject && e.run &&
    (['project','repo','task','attempt','fence','head'] as const).every(k=>e.binding[k]===s[k]) &&
    /^[0-9a-f]{64}$/.test(e.digest) && e.digest===e.actualDigest &&
    Number.isSafeInteger(e.start) && Number.isSafeInteger(e.end) &&
    e.start>0 && e.start<=e.end && e.end<=ctx.now && e.exit===0 && e.outcome==='pass' &&
    ctx.required.length>0 && new Set(ctx.required).size===ctx.required.length &&
    Object.keys(e.gates).length===ctx.required.length &&
    ctx.required.every(k=>Object.hasOwn(e.gates,k) && e.gates[k]==='pass');
  const result=review({...s,validated:valid && e?[e.id]:[]},m,a.agent);
  if(result.state.seen===s.seen) return reject(result.decision);
  return {...result,state:{...result.state,validated:[]}};
}
