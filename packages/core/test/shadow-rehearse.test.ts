import {it,expect} from 'vitest';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';

it('rehearses a disposable second Git project without network or credentials',()=>{
 const dir=mkdtempSync(join(tmpdir(),'gm-demo-'));
 try{
  const git=(...args:string[])=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'});
  git('init','-q');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid',
      '-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','--allow-empty','-qm','fixture');
  const file=join(dir,'profile.json');
  writeFileSync(file,JSON.stringify({project:'neutral',repo:'demo/sample',task:'T1',author:'writer',reviewer:'reader'}));
  const result=JSON.parse(execFileSync(process.execPath,['scripts/shadow-rehearse.mjs',dir,file],{encoding:'utf8'}));
  expect(result.head).toBe(git('rev-parse','HEAD').trim());
  expect(result.blocked).toBe(100);
  expect(result.reopens).toBe(20);
  expect(result.release.status).toBe('HOLD');
  expect(result.release.missing).toHaveLength(42);
 }finally{rmSync(dir,{recursive:true,force:true});}
},30000);
