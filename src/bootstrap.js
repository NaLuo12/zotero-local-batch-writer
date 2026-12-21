'use strict';
// Only data crosses this boundary. No network, code loading or client-provided paths.
const ROOT=PathUtils.join(Services.dirsvc.get('Home',Components.interfaces.nsIFile).path,'ZoteroLocalBatchWriter');
const WORK=ROOT+'/inputs',BOX=ROOT+'/status';
const VERSION='2.1.1';
const db = Zotero.DB, io = IOUtils;
const read = async path => JSON.parse(await io.readUTF8(path));
const assert = (ok, reason) => { if (!ok) throw new Error(reason); };
const keyOK = key => typeof key === 'string' && /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/.test(key);
const clean = v => String(v || '').normalize('NFKC').toLowerCase().trim();
const title = v => clean(v).replace(/<[^>]*>/g, '').replace(/&amp;/g,'&').replace(/[^\p{L}\p{N}]/gu,'');
const doi = v => clean(v).replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:)/,'').replace(/\s/g,'').replace(/[.,;:]+$/,'');
const field = f => Zotero.ItemFields.getID(f);
let timer, running = false, stopped = false;

function status() {
  const tx = db.inTransaction(), sync = !!Zotero.Sync.Runner.syncInProgress;
  const backup = !!(db._onlineBackupInProgress || db._offlineBackupPromise);
  return {tx, sync, backup, locked: !!Zotero.locked, busy: !!(tx || sync || backup || Zotero.locked),
          since: tx ? db.transactionDate : null, version: VERSION};
}
function idle() {
  if (stopped || status().busy) throw new Error('BUSY');
}
const queue=WORK+'/queue';
const profiles={
  rss:['RSS_','RSS'], web:['Web_','Web'],
  nature:['Nature_','Nature'], journal:['Journal_','Journal']
};
const fid=field;
const sql=(q,p=[])=>db.queryAsync(q,p);
const one=(q,p=[])=>db.valueQueryAsync(q,p);
const urlKey=s=>clean(s).replace(/^https?:\/\//,'').split(/[?#]/)[0].replace(/\/$/,'');
const same=(a,b)=>title(a)===title(b);
const html=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const newFile=(path,obj)=>io.writeUTF8(path,JSON.stringify(obj),{tmpPath:path+'.tmp',noOverwrite:true});
async function digest(bytes){
  const buf=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(buf),n=>n.toString(16).padStart(2,'0')).join('');
}
function noteHTML(md,n,marker){
  const lines=md.trim().split(/\r?\n/);
  assert(lines[0].includes(marker) && md.includes('**'+n+'**'),'note identity or count');
  let table=false,entries=0;
  const body=[];
  for(const line of lines){
    if(/^\|.*\|\s*$/.test(line)){
      const cells=line.trim().slice(1,-1).split('|');
      assert(cells.length===12,'note width');
      if(cells.every(c=>/^:?-+:?$/.test(c.trim())))continue;
      if(!table){body.push('<table><tbody>');table=true;}
      body.push('<tr>'+cells.map(c=>'<td>'+html(c.trim()).replace(/&lt;br\s*\/?&gt;/gi,'<br>').replaceAll('&amp;#124;','&#124;')+'</td>').join('')+'</tr>');
      entries++;
    }else{
      if(table){body.push('</tbody></table>');table=false;}
      if(line.trim())body.push('<p>'+html(line)+'</p>');
    }
  }
  if(table)body.push('</tbody></table>');
  assert(entries===n+1,'note row count');
  return body.join('');
}
function authors(list){
  assert(Array.isArray(list),'authors');
  return list.map(a=>{
    if(a.name)return {name:a.name,creatorType:'author'};
    const lastName=a.lastName||a.family;
    assert(typeof lastName==='string' && lastName.trim(),'missing author name');
    return {firstName:a.firstName||a.given||'',lastName,creatorType:'author'};
  });
}
async function load(job){
  const {kind,batch:name,run,note}=job;
  assert(Object.hasOwn(profiles,kind)&&typeof name==='string','scope');
  const parentKey=job.parentKey;
  assert(keyOK(parentKey) && (await read(ROOT+'/parents.json'))[kind]===parentKey,'missing or changed parent key');
  const [prefix,series]=profiles[kind], ymd=name.slice(-6);
  assert(/^\d{6}$/.test(ymd)&&name===prefix+ymd,'invalid batch');
  const day='20'+ymd.slice(0,2)+'-'+ymd.slice(2,4)+'-'+ymd.slice(4);
  assert(new Date(day).toISOString().startsWith(day),'day');
  const marker=series+' '+day, base=WORK+'/'+name+'/';
  const batch={kind,name,day,marker,parentKey};
  async function input(path,i,raw=false){
    const bytes=await io.read(path);
    assert(await digest(bytes)===job.hashes[i],'input changed during wait: '+path);
    const txt=new TextDecoder().decode(bytes);
    return raw?txt:JSON.parse(txt);
  }
  if(kind==='rss'||kind==='web'){
    const rss=kind==='rss', scanPath=base+(rss?name+'_scan':'json/fixed');
    const scan=await input(scanPath+'.json',0), next=await input(scanPath+'.pending.json',1);
    const state=await read(WORK+'/state/'+kind+'.json');
    assert(state.kind===kind && next.kind===kind && next.rules==='2.2.0' &&
      scan.rules===next.rules && state.rules===next.rules && state.cursor===scan.from &&
      next.previous===scan.from && next.cursor===scan.ms && scan.ms>scan.from &&
      new Date(scan.ms+28800000).toISOString().startsWith(day),'stale scan');
    batch.cursor=scan.from;
    const source=await input(base+(rss?name+'_candidates.json':'json/native_input.json'),2);
    const used=new Set();
    batch.rows=(rss?source:source.todo).map(r=>{
      const f=r.fields, s=rss?scan.rows.find(x=>x.feedKey===r.feedKey):scan.rows[r.index];
      assert(s && s.marker===marker && !used.has(s) && same(s.title,f.title) &&
        doi(s.doi)===doi(f.DOI) && f.seriesTitle===marker,'outside scan');
      used.add(s);
      if(rss){
        assert(s.source==='RSS'&&r.id===s.id&&Number.isSafeInteger(s.id)&&r.title===s.title&&
          r.fields.title===s.title&&doi(r.doi)===doi(s.doi)&&(f.url||'')===(s.url||''),'RSS source');
      }
      return {ref:rss?s.feedKey:r.index,f,creators:authors(rss?r.authors:r.creators),source:rss?s:null,link:r.linkKey};
    });
  }else if(kind==='nature'){
    const audit=await input(base+name+'_candidates_audit.json',0);
    assert(audit.batch===name && audit.included.length<=100,'audit');
    batch.rows=audit.included.map(r=>{
      const f=r.verified_fields;
      assert(r.status==='included' && same(r.title,f.title) && doi(r.doi)===doi(f.DOI) &&
        f.publicationTitle && f.seriesTitle===marker,'not included');
      return {ref:r.id,f,creators:authors(r.authors),copy:r.copy_source};
    });
  }else{
    assert(typeof run==='string'&&typeof note==='string'&&new RegExp('^run_'+ymd+'_[0-9_]+$').test(run) &&
      new RegExp('^Overview_'+ymd+'(?:_v[0-9]+)?$').test(note),'journal version');
    const records=await input(WORK+'/journal/'+run+'/candidates.json',0);
    const md=await input(ROOT+'/notes/'+note+'/'+note+'.md',1,true);
    batch.note=note;batch.body=noteHTML(md,records.length,note);
    batch.rows=records.map((r,i)=>{
      assert(['validated_archive_pending','included'].includes(r.status) && typeof r.journal==='string'&&r.journal.trim(),'journal evidence');
      assert(r.doi?clean(md).includes(doi(r.doi)):title(md).includes(title(r.title)),'missing article in note');
      const f={title:r.title,DOI:r.doi,publicationTitle:r.journal,volume:r.volume,issue:r.issue,pages:r.pages,
        date:String(r.date||r.year||''),abstractNote:r.abstract,url:r.source_url};
      if(r.linkKey!==undefined)assert(keyOK(r.linkKey)&&doi(r.doi),'invalid review key');
      return {ref:r.doi||String(i),f,creators:authors(r.creators),link:r.linkKey};
    });
  }
  assert(batch.rows.length===job.count && job.count>0,'count');
  for(const r of batch.rows){
    assert(title(r.f.title)&&(!r.f.url||/^https?:\/\//i.test(r.f.url)),'invalid title or URL');
    r.d=doi(r.f.DOI);r.t=title(r.f.title);r.u=kind==='nature'?urlKey(r.f.url):'';
  }
  return batch;
}
async function checkFeeds(rows){
  const src=rows.filter(r=>r.source||r.copy);
  if(!src.length)return;
  const ids=src.map(r=>r.source?.id??r.copy.itemID);
  assert(ids.every(Number.isSafeInteger),'invalid feed id');
  const data=await sql('SELECT i.itemID AS id,i.libraryID AS lib,i.key AS ik,d.fieldID AS fid,v.value AS val FROM items i JOIN feedItems fi USING(itemID) JOIN feeds f USING(libraryID) JOIN itemData d USING(itemID) JOIN itemDataValues v USING(valueID) WHERE i.itemID NOT IN (SELECT itemID FROM deletedItems) AND d.fieldID IN (?,?,?,?) AND i.itemID IN ('+ids.join(',')+')',[fid('title'),fid('DOI'),fid('abstractNote'),fid('url')]);
  const values=new Map();
  for(const x of data){
    if(!values.has(x.id))values.set(x.id,{key:x.ik,lib:x.lib});
    values.get(x.id)[x.fid]=x.val;
  }
  for(const r of src){
    const s=r.source||r.copy, v=values.get(s.id??s.itemID);
    assert(v&&v.key===(s.feedKey||s.key)&&v.lib!==Zotero.Libraries.userLibraryID,'missing feed');
    if(r.copy)assert(v.lib===s.libraryID && (r.d?doi(v[fid('DOI')])===r.d:same(v[fid('title')],s.title)),'changed copy');
    else{
      assert(v[fid('title')]===s.title && (v[fid('abstractNote')]||'')===(s.abstract||''),'changed feed');
      const raw=v[fid('DOI')];
      assert(raw?doi(raw)===r.d:(!r.d||clean(v[fid('url')]).includes(r.d)),'changed DOI');
    }
  }
}
async function plan(batch,lib){
  const {kind,name,note}=batch;
  const parent=Zotero.Collections.getByLibraryAndKey(lib,batch.parentKey);
  assert(keyOK(batch.parentKey)&&parent&&!parent.deleted&&parent.libraryID===lib,'parent');
  const hits=await sql('SELECT key FROM collections WHERE libraryID=? AND collectionName=? AND parentCollectionID=? AND collectionID NOT IN (SELECT collectionID FROM deletedCollections)',[lib,name,parent.id]);
  assert(hits.length<=1,'ambiguous collection');
  const col=hits.length?Zotero.Collections.getByLibraryAndKey(lib,hits[0].key):null;
  assert(!hits.length || (col&&!col.deleted&&keyOK(col.key)),'invalid collection');
  const members=new Set(col?(await sql('SELECT itemID AS iid FROM collectionItems WHERE collectionID=?',[col.id])).map(x=>x.iid):[]);
  const titles=new Map(),dois=new Map(),urls=new Map();
  for(const r of batch.rows){
    titles.set(r.t,[]);if(r.d)dois.set(r.d,[]);if(r.u)urls.set(r.u,[]);
  }
  const tid=fid('title'),did=fid('DOI'),uid=fid('url');
  const ids=urls.size?[tid,did,uid]:[tid,did];
  idle();
  const all=await sql('SELECT i.itemID AS iid,i.key AS ik,d.fieldID AS fid,v.value AS val FROM items i JOIN itemData d USING(itemID) JOIN itemDataValues v USING(valueID) JOIN itemTypesCombined ty USING(itemTypeID) WHERE i.libraryID=? AND d.fieldID IN ('+ids.map(()=>'?').join(',')+') AND ty.typeName NOT IN (\'attachment\',\'annotation\',\'note\') AND i.itemID NOT IN (SELECT itemID FROM deletedItems)',[lib,...ids]);
  for(const x of all){
    const list=x.fid===tid?titles.get(title(x.val)):x.fid===did?dois.get(doi(x.val)):urls.get(urlKey(x.val));
    if(list)list.push({id:x.iid,key:x.ik});
  }
  const seen=new Set(), todo=[], skipped=[], already=[];
  for(const r of batch.rows){
    const byDOI=dois.get(r.d)||[],byTitle=titles.get(r.t),byURL=urls.get(r.u)||[];
    const keys=[r.d?'d'+r.d:'',r.u?'u'+r.u:'',kind==='journal'&&r.d?'':'t'+r.t].filter(Boolean);
    if(keys.some(k=>seen.has(k))){skipped.push(r.ref);continue;}
    keys.forEach(k=>seen.add(k));
    let matches=byDOI.length?byDOI:byTitle.length?byTitle:byURL;
    if(kind==='journal' && r.d && !byDOI.length && byTitle.length && ['issueinformation','editorialboard'].includes(r.t)){
      // These recurring headings are independent records when their issue DOIs differ.
      const previous=await sql('SELECT itemID AS iid,value AS val FROM itemData JOIN itemDataValues USING(valueID) WHERE fieldID=? AND itemID IN ('+byTitle.map(x=>x.id).join(',')+')',[did]);
      assert(previous.length===byTitle.length && previous.every(x=>doi(x.val)&&doi(x.val)!==r.d),'check issue identity '+r.ref);
      matches=[];
    }
    if(!matches.length){
      assert(!r.link,'requested item missing');
      todo.push(r);continue;
    }
    if(kind==='rss'||(kind==='web'&&!r.link)){skipped.push(r.ref);continue;}
    const exact=matches.filter(x=>!r.link||x.key===r.link);
    assert(exact.length===1,'ambiguous duplicate '+r.ref);
    const old=exact[0];
    assert(keyOK(old.key),'invalid existing key');
    const oldDoi=doi(await one('SELECT value FROM itemData JOIN itemDataValues USING(valueID) WHERE itemID=? AND fieldID=?',[old.id,did]));
    if(kind==='journal' && r.link){
      // Only a reviewed copy sharing both identifiers can be selected.
      assert(oldDoi===r.d && byTitle.some(x=>x.id===old.id),'journal link mismatch');
    }
    if(r.d && oldDoi && oldDoi!==r.d){
      // Issue Information and similar recurring journal titles can legitimately have different DOIs.
      assert(kind==='journal' && !byDOI.length,'conflicting DOI');
      todo.push(r); continue;
    }
    assert(!seen.has('i'+old.id),'multiple rows for same item');
    seen.add('i'+old.id);
    if(members.has(old.id))already.push({...old,ref:r.ref});
    else todo.push({...r,old});
  }
  let existingNote=null;
  if(note&&col){
    const list=await sql('SELECT i.key AS ik,n.note AS body FROM collectionItems ci JOIN itemNotes n USING(itemID) JOIN items i USING(itemID) WHERE ci.collectionID=? AND n.parentItemID IS NULL AND i.itemID NOT IN (SELECT itemID FROM deletedItems)',[col.id]);
    const notes=list.filter(x=>new RegExp('(?:^|[^a-z0-9_])'+note+'(?![a-z0-9_])','i').test(x.body));
    assert(notes.length<=1,'ambiguous note version');
    if(notes.length){
      assert(keyOK(notes[0].ik)&&notes[0].body.includes(batch.body),'existing note differs; review version');
      existingNote=notes[0].ik;
    }
  }
  await checkFeeds(todo.filter(r=>!r.old));
  return {todo,skipped,already,existingNote,col,parent};
}
async function backup(batch,job,result){
  const stamp=new Date(Date.now()+28800000).toISOString().slice(0,19).replace(/\D/g,'');
  const name=batch.kind==='journal'?'Journal':batch.name;
  const suffix='lbw-'+job.id+'-'+Date.now();
  const dest=ROOT+'/backups/zotero.sqlite.backup_before_'+name+'_'+stamp+'_'+suffix;
  idle();
  if(!await db.backUpDatabase({suffix,online:true,force:true})){idle();throw Error('backup failed');}
  result.backup=Zotero.DataDirectory.dir+'/zotero.sqlite.'+suffix+'.bak';
  await io.move(result.backup,dest,{noOverwrite:true});
  result.backup=dest;
  assert((await io.stat(dest)).size>0,'empty backup');
  if(batch.kind==='nature'){
    result.before=ROOT+'/snapshots/zotero_readonly_'+name+'_'+suffix+'_before.sqlite';
    await io.copy(dest,result.before,{noOverwrite:true});
  }
}
function probe(lib,id,key){
  const a=new Zotero.Item('attachment');a.libraryID=lib;a.parentItemID=id;
  assert(!a.id&&a.parentItemID===id&&a.parentItemKey===key,'parent probe');
}
async function storedFields(id){
  const fields=await sql('SELECT fieldID AS fid,value AS val FROM itemData JOIN itemDataValues USING(valueID) WHERE itemID=?',[id]);
  return new Map(fields.map(x=>[x.fid,x.val]));
}
// Measure adjacent phases. db.executeTransaction also waits for notification listeners.
function phase(r,name){
  const elapsed=Date.now()-r.started;
  r.timings[name]=elapsed-Object.values(r.timings).reduce((a,b)=>a+b,0);
}
async function savedMetadata(rows,authors=false){
  const byID=new Map(rows.map(x=>[x.id,{fields:new Map(),authors:[]}]));
  for(let i=0;i<rows.length;i+=300){
    const ids=rows.slice(i,i+300).map(x=>x.id);
    const args=ids.map(()=>'?').join(',');
    const data=await sql('SELECT itemID AS iid,fieldID AS fid,value AS val FROM itemData JOIN itemDataValues USING(valueID) WHERE itemID IN ('+args+')',ids);
    for(const v of data)byID.get(v.iid).fields.set(v.fid,v.val);
    if(authors){
      const names=await sql('SELECT itemID AS iid,firstName,lastName FROM itemCreators JOIN creators USING(creatorID) WHERE itemID IN ('+args+') ORDER BY itemID,orderIndex',ids);
      for(const v of names)byID.get(v.iid).authors.push(v);
    }
  }
  return byID;
}
// Only an add to a *new* collection can share its normal sync trigger. Leave the
// collection, links, ordinary manual imports and other transactions untouched.
// Unknown tag actions must receive the normal notification, so fall back.
function batchOptions(p){
  const linter=Zotero.Linter;
  if(p.col || !p.todo.some(x=>!x.old) || !linter?.data?.alive ||
     typeof linter.hooks?.onLintInBatch!=='function' ||
     !Zotero.Notifier?.EVENT_LEVEL_OPTIONS?.includes('skipAutoSync') ||
     typeof Zotero.Duplicates?.prototype?._findDuplicates!=='function')return null;
  const pref=k=>Zotero.Prefs.get('extensions.zotero.formatmetadata.'+k,true);
  if(!pref('lint.onAdded')||!pref('rule.no-item-duplication'))return null;
  let unread=false;
  if(Zotero.ActionsTags){
    const actions=Zotero.ActionsTags.data?.actions?.map;
    if(typeof actions?.values!=='function')return null;
    for(const a of actions.values()){
      if(!a.enabled)continue;
      if(a.event===1 && a.operation===1 && a.data==='/unread')unread=true;
      else if(a.event!==3)return null;
    }
  }
  // Local metadata rules only. "no-field-misuse" would erase Nature.
  const rules=['no-journal-preprint','no-value-nullish','require-language','no-title-trailing-dot',
    'correct-title-sentence-case','correct-title-punctuation','require-short-title',
    'correct-shortTitle-sentence-case','require-creators','correct-creators-case',
    'correct-creators-punctuation','correct-date-format','correct-extra-order','require-doi',
    'no-doi-prefix','correct-publication-title-alias','correct-publication-title-case',
    'require-journal-abbr','correct-pages-connector','no-issue-extra-zeros','no-volume-extra-zeros',
    'correct-edition-numeral','correct-volume-numeral','correct-bookTitle-sentence-case'].filter(k=>pref('rule.'+k));
  return {unread,rules,linter};
}
async function finishBatch(opt,lib,items,r){
  // Keep Zotero's fuzzy duplicate report, but build its index once for all new
  // records. Neither delete nor merge any items. DOI/title checks ran pre-save.
  const dup=new Zotero.Duplicates(lib);
  await dup._findDuplicates();
  r.duplicateWarnings=[];
  for(const item of items){
    const others=dup.getSetItemsByItemID(item.id).filter(x=>Number(x)!==item.id);
    if(others.length)r.duplicateWarnings.push({key:item.key,others});
  }
  phase(r,'duplicateReview');
  if(opt.rules.length){
    assert(opt.linter.data.alive && !stopped,'Linter stopped');
    assert(!items.some(i=>i.deleted||i.libraryID!==lib||i.hasChanged?.()),'pending user edits');
    const reports=await opt.linter.hooks.onLintInBatch(opt.rules,items,{silent:true});
    r.lintReports=reports?.length||0;
    r.lintFindings=(reports||[]).map(x=>({id:x.itemID,rule:x.ruleID,level:x.level}));
  }
  phase(r,'format');
}
async function checkSaved(batch,result,rows){
  result.postCheck=false;
  const data=await savedMetadata(rows);
  for(const x of rows){
    const values=data.get(x.id).fields;
    assert(values.get(fid('seriesTitle'))===batch.marker,'post-commit seriesTitle '+x.key);
    assert(doi(values.get(fid('DOI')))===x.doi,'post-commit DOI '+x.key);
  }
  result.postCheck=true;
}
// Repair only blank source fields on new items named by a committed Nature receipt.
async function restoreFields(batch,job,result){
  assert(batch.kind==='nature' && validID(job.restore) && !job.inspect,'invalid restore');
  const original=await read(pathFor('jobs',job.restore)), prior=await read(output(job.restore));
  assert(original.id===job.restore && prior.id===job.restore && prior.committed && !original.restore &&
    original.kind===batch.kind && prior.batch===batch.name && original.batch===batch.name &&
    original.parentKey===job.parentKey && original.hashes[0]===job.hashes[0] && prior.created.length,'unverified receipt');
  const lib=Zotero.Libraries.userLibraryID,rev=db._commitCount;
  assert(Number.isSafeInteger(lib)&&lib>0 && Number.isSafeInteger(rev),'library or revision');
  const p=await plan(batch,lib);
  assert(p.col?.key===prior.key && prior.parent===p.parent.key && !p.todo.length && !p.skipped.length,'collection changed');
  const updates=[];
  for(const x of prior.created){
    const row=batch.rows.find(r=>r.ref===x.ref && r.d && r.d===x.doi);
    assert(row && p.already.some(a=>a.ref===x.ref && a.id===x.id && a.key===x.key),'membership changed');
    const v=await storedFields(x.id);
    assert(same(v.get(fid('title')),row.f.title) && doi(v.get(fid('DOI')))===x.doi,'identity changed');
    const fields={};
    for(const name of ['seriesTitle','rights']){
      if(row.f[name] && !v.get(fid(name)))fields[name]=row.f[name];
    }
    if(Object.keys(fields).length)updates.push({x,fields});
  }
  result.restores=job.restore;result.key=prior.key;result.parent=prior.parent;
  if(!updates.length){await checkSaved(batch,result,prior.created);result.status='duplicate';return;}
  idle();assert(db._commitCount===rev,'BUSY');
  await backup(batch,job,result);
  await newFile(queue+'/events/'+job.id+'.'+Date.now()+'.backup.json',{batch:batch.name,mode:result.mode,unread:result.unread,backup:result.backup,before:result.before});
  idle();
  await db.executeTransaction(async()=>{
    assert(!stopped&&!Zotero.Sync.Runner.syncInProgress&&db._commitCount===rev,'BUSY');
    for(const {x,fields} of updates){
      const item=await Zotero.Items.getAsync(x.id);
      assert(item && item.key===x.key && item.libraryID===lib && !item.deleted && item.inCollection(p.col.id),'stale item');
      for(const [name,value] of Object.entries(fields)){
        assert(!item.getField(name),'metadata conflict '+x.key);
        item.setField(name,value);
      }
      await item.save();
      probe(lib,item.id,item.key);
    }
    assert(await db.integrityCheck(),'integrity failed');
  },{waitTimeout:150});
  result.committed=true;result.integrity='ok';result.status='verify_required';
  result.restored=updates.map(({x,fields})=>({key:x.key,fields:Object.keys(fields)}));
  await checkSaved(batch,result,prior.created);
  for(const {x,fields} of updates){
    const v=await storedFields(x.id);
    for(const [name,value] of Object.entries(fields))assert(v.get(fid(name))===value,'post-commit '+name+' '+x.key);
  }
  result.status='restored';
}
async function save(batch,job,result){
  const lib=Zotero.Libraries.userLibraryID;
  idle();
  assert(Number.isSafeInteger(lib)&&lib>0,'unexpected user library');
  const rev=db._commitCount;
  assert(Number.isSafeInteger(rev),'missing revision counter');
  const p=await plan(batch,lib);
  const opt=batchOptions(p);
  result.mode=opt?'batch':'standard';
  result.unread=!!opt?.unread;
  phase(result,'plan');
  result.skipped=p.skipped;result.already=p.already;result.parent=p.parent.key;
  if(p.existingNote)result.noteKey=p.existingNote;
  const addNote=batch.note&&!p.existingNote;
  idle();
  assert(db._commitCount===rev,'BUSY');
  if(!p.todo.length&&!addNote){
    result.status='duplicate';result.key=p.col?.key||null;return;
  }
  await backup(batch,job,result);
  if(batch.cursor!==undefined){
    const s=await read(WORK+'/state/'+batch.kind+'.json');
    assert(s.cursor===batch.cursor,'cursor changed');
  }
  idle();
  await newFile(queue+'/events/'+job.id+'.'+Date.now()+'.backup.json',{batch:batch.name,mode:result.mode,unread:result.unread,backup:result.backup,before:result.before});
  idle();
  phase(result,'backup');
  const created=[],linked=[],newItems=[],sources=[];
  let key,total,noteKey;
  await db.executeTransaction(async()=>{
    assert(!stopped&&!Zotero.Sync.Runner.syncInProgress&&db._commitCount===rev,'BUSY');
    let c=p.col;
    if(!c){
      c=new Zotero.Collection(); c.libraryID=lib;c.parentID=p.parent.id;c.name=batch.name;
      await c.save();
    }
    key=c.key;
    assert(keyOK(key)&&await one('SELECT COUNT(*) FROM collections WHERE collectionID=? AND key=? AND collectionName=? AND parentCollectionID=? AND libraryID=?',[c.id,key,batch.name,p.parent.id,lib])===1,'collection');
    const count=()=>one('SELECT COUNT(*) FROM collectionItems WHERE collectionID=?',[c.id]);
    const before=await count();
    for(const row of p.todo){
      const f=row.f;
      let item;
      if(row.old){
        item=await Zotero.Items.getAsync(row.old.id);
        assert(item&&!item.deleted&&item.libraryID===lib&&item.key===row.old.key,'changed item');
      }else{
        item=new Zotero.Item('journalArticle');item.libraryID=lib;
        for(const k of ['title','DOI','publicationTitle','volume','issue','pages','url','language','rights','date','abstractNote','extra','ISSN','journalAbbreviation']){
          if(f[k]!=null&&f[k]!==''){
            assert(['string','number'].includes(typeof f[k]),'field type');
            item.setField(k,String(f[k]));
          }
        }
        item.setField('seriesTitle',batch.marker);
        item.setCreators(row.creators);
      }
      if(!row.old&&opt?.unread)item.addTag('/unread');
      item.addToCollection(c.id);
      if(!row.old&&opt)await item.save({skipAutoSync:true,skipSelect:true});
      else await item.save();
      assert(keyOK(item.key),'invalid article key');
      probe(lib,item.id,item.key);
      const info={id:item.id,key:item.key,ref:row.ref,doi:row.d,parentProbe:true};
      if(batch.kind==='rss')info.feedKey=row.ref;
      if(batch.kind==='web')info.index=row.ref;
      if(!row.old){newItems.push(item);sources.push(row);}
      (row.old?linked:created).push(info);
    }
    phase(result,'save');
    const checkAuthors=batch.kind==='web'||batch.kind==='nature';
    const saved=await savedMetadata(created,checkAuthors);
    for(const [i,x] of created.entries()){
      const row=sources[i], f=row.f;
      const {fields:map,authors:authorsDB}=saved.get(x.id);
      assert(map.get(fid('seriesTitle'))===batch.marker && same(map.get(fid('title')),f.title)&&doi(map.get(fid('DOI')))===row.d,'metadata mismatch');
      if(checkAuthors){
        for(const k of ['publicationTitle','volume','issue','pages','abstractNote','url','date']){
          if(!f[k])continue;
          const stored=map.get(fid(k));
          assert(k==='date'?stored?.includes(String(f[k])):stored===String(f[k]),'field '+k);
        }
        assert(authorsDB.length===row.creators.length && authorsDB.every((a,i)=>a.lastName===(row.creators[i].lastName||row.creators[i].name)&&(a.firstName||'')===(row.creators[i].firstName||'')),'author mismatch');
      }
    }
    for(const x of p.already)probe(lib,x.id,x.key);
    if(addNote){
      const n=new Zotero.Item('note');n.libraryID=lib;n.setNote(batch.body);n.addToCollection(c.id);await n.save();
      noteKey=n.key;
      const stored=await one('SELECT note FROM itemNotes JOIN collectionItems USING(itemID) WHERE itemID=? AND collectionID=? AND parentItemID IS NULL',[n.id,c.id]);
      assert(keyOK(noteKey)&&stored?.includes(batch.body),'note verification');
    }
    total=await count();
    const members=await sql('SELECT i.itemID AS iid,i.key AS ik FROM collectionItems ci JOIN items i USING(itemID) WHERE ci.collectionID=? AND i.libraryID=?',[c.id,lib]);
    const map=new Map(members.map(x=>[x.iid,x.ik]));
    assert(total===before+p.todo.length+Number(!!addNote)&&[...created,...linked,...p.already].every(x=>map.get(x.id)===x.key),'membership');
    phase(result,'verify');
    assert(await db.integrityCheck(),'integrity failed');
    phase(result,'integrity');
  },{waitTimeout:150});
  phase(result,'commitAndNotify');
  Object.assign(result,{key,total,created,linked,status:'written',integrity:'ok',committed:true,notesCreated:noteKey?1:0});
  if(noteKey)result.noteKey=noteKey;
  if(opt)await finishBatch(opt,lib,newItems,result);
  await checkSaved(batch,result,created);
  phase(result,'postCheck');
  if(batch.kind==='nature'){
    const suffix='lbw-post-'+job.id;
    const path=ROOT+'/snapshots/zotero_readonly_'+batch.name+'_'+job.id+'_after.sqlite';
    result.status='verify_required';
    if(status().busy || !await db.backUpDatabase({suffix,online:true,force:true}))return;
    await io.move(Zotero.DataDirectory.dir+'/zotero.sqlite.'+suffix+'.bak',path,{noOverwrite:true});
    result.after=path;result.status='written';phase(result,'snapshot');
  }
}
const validID=id=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id);
const pathFor=(dir,id)=>queue+'/'+dir+'/'+id+'.json';
const output=id=>pathFor('results',id);
let inboxTimer, checking=false, current=null, nextCheck=0;
async function handle(job){
  const start=Date.now();
  const r={id:job.id,batch:job.batch,kind:job.kind,version:VERSION,started:start,timings:{},created:[],linked:[],skipped:[],ok:false};
  try{
    assert(validID(job.id),'job id');
    idle();
    const batch=await load(job);phase(r,'input');
    if(job.inspect===true){r.status='validated';r.count=batch.rows.length;r.inspect=true;}
    else if(job.restore)await restoreFields(batch,job,r);
    else await save(batch,job,r);
    r.ok=['duplicate','written','validated','restored'].includes(r.status);
  }catch(e){
    r.error=String(e);
    r.status=r.committed?'verify_required':(e.message==='BUSY'||e.name==='TimeoutError')?'busy':'error';
  }
  r.elapsedMs=Date.now()-start;
  return r;
}
async function files(dir){
  return (await io.getChildren(queue+'/'+dir)).filter(p=>/\/[0-9a-f]{32}\.json$/.test(p));
}
async function runNext(){
  if(stopped||running||Date.now()<nextCheck||status().busy)return;
  running=true;
  try{
    const active=await files('active');
    const jobs=active.length?active:await files('pending');
    if(!jobs.length)return;
    const ordered=[];
    for(const path of jobs){
      try{
        const id=path.slice(-37,-5);
        const order=JSON.parse(await io.readUTF8(path)).order;
        ordered.push({id,path,order});
      }catch(e){
        if(await io.exists(path)){
          const id=path.slice(-37,-5);
          if(!await io.exists(output(id)))await newFile(output(id),{id,status:'error',error:'invalid queue record',ok:false});
          await io.remove(path,{ignoreAbsent:true});
        }
      }
    }
    if(!ordered.length||status().busy||stopped)return;
    const {id,path}=ordered.sort((a,b)=>a.order-b.order)[0];
    const claimed=pathFor('active',id);
    if(!active.length){
      try{await io.move(path,claimed,{noOverwrite:true});}
      catch(e){if(!await io.exists(path))return;throw e;}
    }
    if(await io.exists(output(id))){await io.remove(claimed);return;}
    current=id;
    let job=await read(claimed);
    const result=job.id===id?await handle(job):{id,status:'error',ok:false,error:'wrong id'};
    if(result.status==='busy'){
      await newFile(queue+'/events/'+id+'.'+Date.now()+'.busy.json',result);
      await io.move(claimed,pathFor('pending',id),{noOverwrite:true});
      nextCheck=Date.now()+2500;
      return;
    }
    await newFile(output(id),result);
    await io.remove(claimed,{ignoreAbsent:true});
  }catch(e){nextCheck=Date.now()+5000;Zotero.logError(e);}
  finally{current=null;running=false;}
}
// Keep the original status channel responsive, even during a long write.
// The status channel never accepts write requests.
async function inbox(){
  if(stopped||checking)return;
  checking=true;
  const path=BOX+'/request.json';
  try{
    if(!await io.exists(path))return;
    const req=await read(path);
    assert(validID(req.id),'request ID');
    const claim=BOX+'/'+req.id+'.accepted.json';
    await io.move(path,claim,{noOverwrite:true});
    const job=await read(claim);
    const state=status();
    if(current){state.busy=true;state.worker=current;}
    const r={id:req.id,state,ok:false,created:[],linked:[],skipped:[]};
    try{
      assert(req.id===job.id&&Date.now()-job.at>=0&&Date.now()-job.at<5000,'expired');
      if(job.action==='status'){
        r.status=state.busy?'busy':'ready';r.ok=!state.busy;
        r.pending=(await files('pending')).length;r.active=(await files('active')).length;
      }else throw Error('status only');
    }catch(e){r.status='error';r.error=String(e);}
    await newFile(BOX+'/'+req.id+'.result.json',r);
  }catch(e){Zotero.logError(e);}
  finally{checking=false;}
}
function install(){}
function uninstall(){}
async function startup(){
  await Zotero.initializationPromise;
  for(const folder of [ROOT,WORK,BOX,ROOT+'/backups',ROOT+'/snapshots',queue,
     ...['jobs','active','pending','events','results'].map(dir=>queue+'/'+dir)]){
    await IOUtils.makeDirectory(folder,{permissions:0o700,ignoreExisting:true});
  }
  stopped=false;
  inboxTimer=setInterval(inbox,650);
  timer=setInterval(runNext,1600);
}
function shutdown(){stopped=true;clearInterval(timer);clearInterval(inboxTimer);}
