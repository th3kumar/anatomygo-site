// Ask tutor tests: type-checks supabase/functions/_shared/ask strictly (the root tsconfig leaves supabase/ out), then
// bundles its *.test.ts files with esbuild and runs them with node:test, as test-search.mjs does. No network, no model.
// Run: npm run test:ask
import {build} from 'esbuild';
import {readdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const dir='supabase/functions/_shared/ask',sources=readdirSync(dir).filter(f=>f.endsWith('.ts')).map(f=>join(dir,f));
const tsc=spawnSync(process.execPath,['node_modules/typescript/bin/tsc','--noEmit','--strict','--target','es2022','--lib','es2022,dom','--module','esnext',
 '--moduleResolution','bundler','--allowImportingTsExtensions','--types','node','--skipLibCheck',...sources],{stdio:'inherit'});
if(tsc.status!==0){process.exitCode=tsc.status??1;process.exit();}
const tests=sources.filter(f=>f.endsWith('.test.ts')),out=mkdtempSync(join(tmpdir(),'ask-tests-'));
try{
 await build({entryPoints:tests,outdir:out,bundle:true,platform:'node',format:'esm',outExtension:{'.js':'.mjs'},logLevel:'warning',external:['node:*']});
 const r=spawnSync(process.execPath,['--test',...readdirSync(out).map(f=>join(out,f))],{stdio:'inherit'});
 process.exitCode=r.status??1;
}finally{rmSync(out,{recursive:true,force:true});}
