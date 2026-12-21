"""Zotero Local Batch Writer. Submission does not require Zotero to be running."""
from pathlib import Path
import argparse, datetime, fcntl, hashlib, json, os, re, sys, time, uuid

ROOT = Path.home()/'ZoteroLocalBatchWriter'
BOX = ROOT / 'inputs/queue'
PATTERNS = {'rss':'RSS_','web':'Web_',
            'nature':'Nature_', 'journal':'Journal_'}
def read(p):
    return json.loads(p.read_text())

def paths(kind, batch, run=None, note=None):
    if kind!='journal' and (run or note):raise ValueError('Only journal accepts --run and --note')
    if not re.fullmatch(re.escape(PATTERNS[kind])+r'[0-9]{6}',batch):
        raise ValueError('batch name/source mismatch')
    day=batch[-6:]
    datetime.datetime.strptime(day,'%y%m%d')
    base='inputs/'+batch+'/'
    if kind=='rss':
        return [base+batch+x for x in ('_scan.json','_scan.pending.json','_candidates.json')]
    if kind=='web':
        return [base+'json/'+x for x in ('fixed.json','fixed.pending.json','native_input.json')]
    if kind=='nature':
        return [base+batch+'_candidates_audit.json']
    if not re.fullmatch('run_'+day+r'_[0-9_]+',run or '') or not re.fullmatch('Overview_'+day+r'(?:_v[0-9]+)?',note or ''):
        raise ValueError('Specify --run run_YYMMDD_HHMMSS and --note Overview_YYMMDD[_vN]')
    return ['inputs/journal/'+run+'/candidates.json','notes/'+note+'/'+note+'.md']

def prepare(kind,batch,run=None,note=None):
    files=paths(kind,batch,run,note)
    parent=read(ROOT/'parents.json')[kind]
    if not isinstance(parent,str) or not re.fullmatch('[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}',parent):
        raise ValueError('Configure a valid personal-library parent key')
    hashes=[]
    for rel in files:
        p=ROOT/rel
        if p.resolve()!=p: raise ValueError('No symlinks for queue inputs')
        hashes.append(hashlib.sha256(p.read_bytes()).hexdigest())
    last=read(ROOT/files[-1 if kind!='journal' else 0])
    rows={'web':lambda:last['todo'],'nature':lambda:last['included']}.get(kind,lambda:last)()
    if not isinstance(rows,list):raise ValueError('Expected a candidate list')
    return dict(kind=kind,batch=batch,parentKey=parent,run=run,note=note,hashes=hashes,count=len(rows))

def atomic_new(p,obj):
    tmp=p.with_suffix('.'+uuid.uuid4().hex+'.tmp')
    with tmp.open('x') as f:
        json.dump(obj,f,ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    try:os.link(tmp,p)
    finally:tmp.unlink()

def init():
    for name in ('pending','active','jobs','results','events'):
        (BOX/name).mkdir(mode=0o700,parents=True,exist_ok=True)

def state(job):
    key=job['id']+'.json'
    output=BOX/'results'/key
    if output.exists():return read(output)
    for folder in ('active','pending'):
        if (BOX/folder/key).exists():return {**job,'status':folder}
    if output.exists():return read(output)
    return {**job,'status':'unknown'}

def submit(meta, retry=False):
    init()
    if not meta['count']:return {'status':'empty','count':0,'batch':meta['batch']}
    with (BOX/'submit.lock').open('a') as f:
        fcntl.flock(f,fcntl.LOCK_EX)
        now=time.time_ns()
        last=0
        for path in sorted((BOX/'jobs').glob('*.json'),key=lambda p:read(p)['order'],reverse=True):
            job=read(path)
            last=max(last,job['order'])
            if job.get('restore')!=meta.get('restore') or job.get('inspect')!=meta.get('inspect') or job['batch']!=meta['batch'] or job.get('note')!=meta.get('note'):continue
            current=state(job)
            if meta.get('inspect') and current['status'] in ('validated','error','cancelled'):break
            if current['status'] in ('error','cancelled') and retry:break
            if job.get('parentKey')!=meta.get('parentKey') or job['hashes']!=meta['hashes']:
                raise ValueError('Different content for this batch. Check receipt '+job['id']+' before proceeding.')
            return current
        ident=uuid.uuid4().hex
        job=dict(meta,id=ident,at=now//1000000,order=max(now//1000,last+1))
        p=BOX/'jobs'/(ident+'.json')
        atomic_new(p,job)
        os.link(p,BOX/'pending'/p.name)
        return state(job)

def lookup(ident):
    if not re.fullmatch('[0-9a-f]{32}',ident):raise ValueError('Invalid job ID')
    return read(BOX/'jobs'/(ident+'.json'))

def main():
    parser=argparse.ArgumentParser()
    sub=parser.add_subparsers(dest='op',required=True)
    for op in ('enqueue','check','validate'):
        p=sub.add_parser(op)
        p.add_argument('kind',choices=PATTERNS)
        p.add_argument('batch')
        p.add_argument('--run')
        p.add_argument('--note')
        if op=='enqueue':p.add_argument('--retry',action='store_true')
    p=sub.add_parser('list');p.add_argument('--kind',choices=PATTERNS);p.add_argument('--all',action='store_true')
    p=sub.add_parser('result');p.add_argument('id');p.add_argument('--wait',type=int,default=0)
    p=sub.add_parser('cancel');p.add_argument('id')
    p=sub.add_parser('restore-source');p.add_argument('id')
    sub.add_parser('status')
    p=sub.add_parser('init');p.add_argument('parent',help='Key of an existing personal collection')
    args=parser.parse_args()
    if args.op=='init':
        if not re.fullmatch('[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}',args.parent):
            raise ValueError('Expected an 8-character Zotero collection key')
        init()
        for d in ('status','backups','snapshots','notes','inputs/state','inputs/journal'):
            (ROOT/d).mkdir(parents=True,exist_ok=True,mode=0o700)
        config=ROOT/'parents.json'
        if config.exists():raise ValueError('Already initialized. Review '+str(config))
        atomic_new(config,{k:args.parent for k in PATTERNS})
        result={'config':str(config)}
    elif args.op in ('enqueue','check','validate'):
        meta=prepare(args.kind,args.batch,args.run,args.note)
        if args.op=='validate':
            meta['inspect']=True
            result=submit(meta)
        else:
            result=submit(meta,args.retry) if args.op=='enqueue' else meta
    elif args.op=='restore-source':
        job=lookup(args.id)
        if job['kind']!='nature' or job.get('restore') or not state(job).get('committed'):
            raise ValueError('Expected a committed Nature/Science import')
        meta=prepare('nature',job['batch'])
        if meta['parentKey']!=job['parentKey'] or meta['hashes']!=job['hashes']:raise ValueError('Changed source')
        result=submit(dict(meta,restore=args.id),retry=True)
    elif args.op=='status':
        folder=ROOT/'status'
        folder.mkdir(parents=True,exist_ok=True,mode=0o700)
        ident=uuid.uuid4().hex
        request=folder/'request.json'
        reply=folder/(ident+'.result.json')
        with (folder/'client.lock').open('a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            try:
                atomic_new(request,dict(id=ident,at=time.time_ns()//1000000,action='status'))
                timeout=time.monotonic()+6
                while not reply.exists() and time.monotonic()<timeout:time.sleep(.1)
                if not reply.exists():raise ValueError('No reply. Is Zotero running?')
                result=read(reply)
            finally:
                try:
                    if read(request)['id']==ident:request.unlink()
                except FileNotFoundError:pass
    elif args.op=='list':
        result=[]
        for p in (BOX/'jobs').glob('*.json'):
            job=read(p)
            if args.kind and job['kind']!=args.kind:continue
            s=state(job)['status']
            if args.all or s in ('pending','active','unknown','error','verify_required'):
                result.append({k:v for k,v in job.items() if k!='hashes'}|{'status':s})
        result.sort(key=lambda x:x['order'])
    else:
        job=lookup(args.id)
        if args.op=='cancel':
            p=BOX/'pending'/(args.id+'.json')
            os.rename(p,BOX/'events'/(args.id+'.cancelled.json'))
            atomic_new(BOX/'results'/p.name,dict(id=args.id,batch=job['batch'],status='cancelled',ok=False))
        end=time.monotonic()+getattr(args,'wait',0)
        result=state(job)
        while result['status'] in ('active','pending') and time.monotonic()<end:
            time.sleep(.25)
            result=state(job)
    print(json.dumps(result,ensure_ascii=False,indent=2))
    if isinstance(result,dict) and result.get('status') in ('error','unknown'):return 1
    return 0

if __name__=='__main__':
    os.umask(0o077)
    try:sys.exit(main())
    except (ValueError,KeyError,TypeError,OSError,IndexError) as e:sys.exit(str(e))
