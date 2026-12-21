'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('src/bootstrap.js','utf8');
const Zotero={Libraries:{userLibraryID:1},Prefs:{get:()=>false},DB:{}};
async function test(){
  const path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'zotero-test-'));
  const home=fs.realpathSync(tmp);
  const opts={encoding:'utf8',env:{...process.env,HOME:home},stdio:['ignore','pipe','pipe']};
  const py=(...args)=>cp.execFileSync(process.env.TEST_PYTHON||'python3',['-B',...args],opts);
  const env={Zotero,PathUtils:{join:path.join},TextDecoder,crypto:require('node:crypto').webcrypto,
    Components:{interfaces:{nsIFile:{}}},Services:{dirsvc:{get:()=>({path:home})}},
    IOUtils:{exists:async f=>fs.existsSync(f),read:f=>fs.promises.readFile(f),
      readUTF8:f=>fs.promises.readFile(f,'utf8'),readJSON:async f=>JSON.parse(fs.readFileSync(f,'utf8'))}};
  try {
    const api=vm.runInNewContext(source+'\n({load,plan,handle,status,runNext})',env);
    const writer=(...args)=>JSON.parse(py('scripts/writer.py',...args));
    const dir=path.join(home,'ZoteroLocalBatchWriter');
    py('examples/demo.py',dir);
    assert.throws(()=>writer('init','BAD'));
    writer('init','ABCDEFGH');
    assert.throws(()=>writer('init','ABCDEFGH'));
    Zotero.DB.inTransaction=()=>false;
    Zotero.Sync={Runner:{syncInProgress:true}};
    assert.equal(api.status().busy,true);
    Zotero.Sync.Runner.syncInProgress=false;
    Zotero.ItemFields={getID:k=>({title:1,DOI:2,url:3}[k])};
    Zotero.Collections={getByLibraryAndKey:()=>({libraryID:1,id:5})};
    Object.assign(env.IOUtils,{
      getChildren:async root=>fs.readdirSync(root).map(n=>path.join(root,n)),
      move:async(a,b)=>fs.renameSync(a,b),remove:async p=>fs.unlinkSync(p),
      writeUTF8:async(p,s)=>fs.writeFileSync(p,s,{flag:'wx'})
    });
    const first=writer('validate','rss','RSS_300101'),second=writer('validate','web','Web_300101');
    Zotero.Sync.Runner.syncInProgress=true;
    await api.runNext();
    assert.equal(writer('result',first.id).status,'pending');
    Zotero.Sync.Runner.syncInProgress=false;
    await api.runNext();
    assert.equal(writer('result',first.id).status,'validated');
    assert.equal(writer('result',second.id).status,'pending');
    await api.runNext();
    assert.equal(writer('result',second.id).status,'validated');
    let last=0;
    for(const kind of ['RSS','Web','Journal','Nature']){
      const name=kind+'_300101';
      const args=[kind.toLowerCase(),name];
      if(kind==='Journal')args.push('--run','run_300101_100000','--note','Overview_300101');
      assert.equal(writer('check',...args).count,1);
      const job=writer('enqueue',...args);
      assert(job.order>last);last=job.order;
      assert.equal(writer('enqueue',...args).id,job.id);
      assert.equal(job.status,'pending');
      const batch=await api.load(job);
      assert.equal(batch.rows.length,1);
      assert.equal((await api.handle({...job,inspect:true})).status,'validated');
      await assert.rejects(api.load({...job,parentKey:'ABCDEFGJ'}),/parent/);
      await assert.rejects(api.load({...job,hashes:['0']}),/input changed/);
      if(kind==='Nature'){
        Zotero.DB.queryAsync=async()=>[];
        batch.rows.push({...batch.rows[0],ref:'copy'});
        const plan=await api.plan(batch,1);
        assert.equal(plan.todo.length,1);
        assert.equal(plan.skipped.length,1);
        Zotero.DB.queryAsync=async q=>q.includes('JOIN itemTypesCombined')?
          [{iid:17,ik:'BCDEFGHJ',fid:2,val:batch.rows[0].d}]:[];
        Zotero.DB.valueQueryAsync=async()=>batch.rows[0].d;
        assert.equal((await api.plan(batch,1)).todo[0].old.id,17);
        fs.appendFileSync(path.join(dir,'inputs',name,name+'_candidates_audit.json'),' ');
        await assert.rejects(api.load(job),/input changed/);
        assert.throws(()=>writer('enqueue',...args));
      }
      assert.equal(writer('cancel',job.id).status,'cancelled');
    }
    assert.equal(writer('list','--all').length,6);
  }finally{fs.rmSync(tmp,{recursive:true,force:true})}
}
test().then(()=>console.log("Offline tests passed")).catch(err=>{console.error(err);process.exitCode=1});
