import json,base64,sys,os
# usage: extract.py <mcp-result-file> <dest-root>
s=open(sys.argv[1]).read()
d,_=json.JSONDecoder().raw_decode(s[s.find('{'):])
for f in d.get('files',[d]):
    c=f.get('content')
    if c is None: print('nocontent',f.get('path')); continue
    b=base64.b64decode(c)
    p=os.path.join(sys.argv[2],f['path']); os.makedirs(os.path.dirname(p),exist_ok=True)
    open(p,'wb').write(b); print(f['path'],len(b), 'TRUNC' if f.get('truncated') else '')
