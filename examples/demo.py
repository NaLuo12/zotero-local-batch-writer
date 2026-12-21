"""Fictional examples. Creates files in the named, new folder only."""
import json,sys
from pathlib import Path
if len(sys.argv)!=2:raise SystemExit('Provide a new example folder')
root=Path(sys.argv[1]).absolute()
root.mkdir(mode=0o700)
def save(name,data):
    p=root/name
    p.parent.mkdir(parents=True,exist_ok=True)
    p.write_text(data if isinstance(data,str) else json.dumps(data,indent=2),encoding='utf8')
people=[dict(firstName='Alex',lastName='Example')]
for i,kind in enumerate(('RSS','Web','Nature','Journal')):
    batch=kind+'_300101'
    folder='inputs/'+batch+'/'
    marker=kind+' 2030-01-01'
    title='Fictional sample for '+kind
    doi='10.5555/example-'+kind.lower()
    journal='Example Journal'
    f=dict(title=title,DOI=doi,publicationTitle=journal,seriesTitle=marker)
    if kind=='Nature':
        record=dict(id='example',title=title,doi=doi,authors=people,status='included',verified_fields=f)
        save(folder+batch+'_candidates_audit.json',dict(batch=batch,included=[record]))
    elif kind=='Journal':
        item=dict(title=title,doi=doi,journal=journal,year=2030,volume='1',issue='1',pages='1',
                  source_url='https://example.org/sample',abstract='Fictional',creators=people,status='included')
        save('inputs/journal/run_300101_100000/candidates.json',[item])
        def line(row):return '|'+'|'.join(row)+'|\n'
        note='# Overview_300101 **1**\n\n'+line(['Field '+str(n) for n in range(12)])+line(['---']*12)+line([title,doi]+['']*10)
        save('notes/Overview_300101/Overview_300101.md',note)
    else:
        rss=kind=='RSS'
        start=1893369600000
        end=1893456000000
        name=kind.lower()
        scan=folder+(batch+'_scan' if rss else 'json/fixed')
        meta=dict(rules='2.2.0',kind=name)
        row=dict(title=title,doi=doi,marker=marker,source=kind)
        if rss:row.update(id=123,feedKey='ABCDEFGH')
        save('inputs/state/'+name+'.json',dict(meta,cursor=start))
        save(scan+'.json',{**meta,'from':start,'ms':end,'rows':[row]})
        save(scan+'.pending.json',dict(meta,previous=start,cursor=end))
        if rss:save(folder+batch+'_candidates.json',[dict(row,fields=f,authors=people)])
        else:save(folder+'json/native_input.json',dict(todo=[dict(index=0,fields=f,creators=people)]))
