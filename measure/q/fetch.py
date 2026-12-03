import json,urllib.request,urllib.parse,time,random,os,io,re
import numpy as np, soundfile as sf
E=os.path.dirname(os.path.abspath(__file__)); C=E+'/clips'; random.seed(20)
def get(u,raw=False):
    for i in range(6):
        try:
            b=urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'python'}),timeout=90).read(); return b if raw else json.loads(b)
        except Exception as e: err=e; time.sleep(4*(i+1))
    raise err
def to16(b):
    x,sr=sf.read(io.BytesIO(b),dtype='float32',always_2d=True); x=x.mean(1)
    if sr!=16000:
        n=int(len(x)*16000/sr); k=np.fft.rfft(x); m=n//2+1
        k=k[:m] if m<=len(k) else np.pad(k,(0,m-len(k))); x=np.fft.irfft(k,n)*(n/len(x)); x=x.astype('float32')
    return x
sets={'read':('openslr/librispeech_asr','other','test','text',60,2,30,None),
      'accent':('edinburghcstr/edacc','default','test','text',80,4,25,'accent'),
      'command':('marcel-gohsen/slurp','default','test','transcript',120,1,15,None)}
man=[]
for name,(ds,c,s,key,want,lo,hi,extra) in sets.items():
    base=f'https://datasets-server.huggingface.co/rows?dataset={urllib.parse.quote(ds,safe="")}&config={c}&split={s}'
    total=get(base+'&offset=0&length=1')['num_rows_total']; got=0; seen=set()
    while got<want:
        for r in get(base+f'&offset={random.randrange(total-12)}&length=12')['rows']:
            row=r['row']; t=row[key].strip()
            if got>=want or r['row_idx'] in seen or t in seen or len(t.split())<3: continue
            a=row['audio']; a=a[0] if isinstance(a,list) else a
            if random.random()>.4: continue
            x=to16(get(a['src'],True)); d=len(x)/16000
            if not lo<=d<=hi: continue
            seen|={r['row_idx'],t}; got+=1; f=f'{name}-{got:03d}.wav'; sf.write(f'{C}/{f}',x,16000,subtype='PCM_16')
            man.append(dict(file=f,set=name,ref=t,dur=round(d,2),tag=row.get(extra) if extra else None,row=r['row_idx'],spk=row.get('speaker_id')))
        time.sleep(.5)
    print(name,got,flush=True); json.dump(man,open(E+'/manifest.json','w'),indent=0)
