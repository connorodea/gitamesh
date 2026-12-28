import { DatabaseSync } from 'node:sqlite';
import { receive } from '../packages/core/src/shadow-review.ts';

const scope = s => JSON.stringify([s.project,s.repo,s.task,s.attempt,s.fence,s.head,s.author,s.reviewer]);
const delays=[1,5,30,120,600];

/** Private local shadow database only. Never open the daemon DB here. */
export function journal(file){
 const db=new DatabaseSync(file);
 db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS shadow(
 seq INTEGER PRIMARY KEY, project TEXT NOT NULL, mid TEXT NOT NULL,
 scope TEXT NOT NULL, body TEXT NOT NULL, phase TEXT NOT NULL,
 tries INTEGER DEFAULT 0, due INTEGER DEFAULT 0, status TEXT DEFAULT 'pending',
 UNIQUE(project,mid)); CREATE INDEX IF NOT EXISTS shadow_scope ON shadow(scope,seq);`);
 const sql=q=>db.prepare(q);
 return {
  close:()=>db.close(),
  accept(snapshot,wire,ctx,beforeCommit=()=>{}){
   db.exec('BEGIN IMMEDIATE');
   try {
    const key=scope(snapshot);
    const last=sql('SELECT mid,phase FROM shadow WHERE scope=? ORDER BY seq DESC LIMIT 1').get(key);
    const state={...snapshot,phase:last?.phase??'open',last:last?.mid??'-',seen:{},validated:[]};
    const result=receive(state,wire,ctx);
    if(['identity','schema','route','stale'].includes(result.decision)||!snapshot.active){
      db.exec('ROLLBACK'); return result.decision;
    }
    const m=JSON.parse(wire.body);
    const body=JSON.stringify(m,Object.keys(m).sort());
    const old=sql('SELECT scope,body FROM shadow WHERE project=? AND mid=?').get(snapshot.project,m.id);
    if(old){
      db.exec('ROLLBACK');
      return old.scope===key && old.body===body?'duplicate':'collision';
    }
    if(result.state.seen===state.seen){db.exec('ROLLBACK');return result.decision;}
    sql('INSERT INTO shadow(project,mid,scope,body,phase) VALUES(?,?,?,?,?)')
      .run(snapshot.project,m.id,key,body,result.decision);
    beforeCommit();
    db.exec('COMMIT');
    return result.decision;
   }catch(err){db.exec('ROLLBACK');throw err;}
  },
  // Single local consumer. A sink must deduplicate on project + mid.
  pending(s,now){
    return sql("SELECT seq,mid,phase,tries,due FROM shadow WHERE scope=? AND status='pending' ORDER BY seq LIMIT 1")
      .all(scope(s)).filter(r=>r.due<=now);
  },
  settle(s,row,success,now){
   const delay=delays[row.tries];
   const next=success?'done':delay?'pending':'dead';
   const due=delay?now+Math.ceil(delay*1000*(1+Math.random()/10)):now;
   const r=sql("UPDATE shadow SET status=?,tries=tries+1,due=? WHERE scope=? AND seq=? AND tries=? AND status='pending'")
    .run(next,due,scope(s),row.seq,row.tries);
   return r.changes===1?next:'conflict';
  },
  redrive(s,id){
   return sql("UPDATE shadow SET status='pending',tries=0,due=0 WHERE scope=? AND mid=? AND status='dead'")
    .run(scope(s),id).changes===1;
  }
 };
}
