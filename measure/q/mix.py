import json,os,numpy as np,soundfile as sf
E=os.path.dirname(os.path.abspath(__file__)); C=E+'/clips'; rng=np.random.default_rng(20)
man=json.load(open(E+'/manifest.json')); read=[m for m in man if m['set']=='read']; acc=[m for m in man if m['set']=='accent']
rd=lambda f: sf.read(f'{C}/{f}',dtype='float32')[0]
def babble(n):
    b=np.zeros(n,'float32')
    for i in rng.choice(len(acc),6,replace=False):
        x=rd(acc[i]['file']); x=x/(np.sqrt((x**2).mean())+1e-9); b+=np.resize(x,n)
    return b
def fan(n):
    f=np.fft.rfft(rng.standard_normal(n)); k=np.maximum(np.fft.rfftfreq(n,1/16000),40); return np.fft.irfft(f/k**.9,n).astype('float32')
def mix(x,z,snr):
    z=z*np.sqrt((x**2).mean()/((z**2).mean()*10**(snr/10))); y=x+z; return (y/max(1,np.abs(y).max()*1.02)).astype('float32')
out=[]
for m in read:
    x=rd(m['file'])
    for name,fn,snr in (('babble10',babble,10),('babble5',babble,5),('fan5',fan,5)):
        f=m['file'].replace('read',name); sf.write(f'{C}/{f}',mix(x,fn(len(x)),snr),16000,subtype='PCM_16'); out.append({**m,'file':f,'set':name})
# timing clips: exactly 5, 15 and 60 s of speech, joined from read clips
allx=np.concatenate([rd(m['file']) for m in read]); t=[]
for d in (5,15,60):
    for j in range(5):
        s=int((j*61)%max(1,len(allx)/16000-d)*16000); f=f'time{d}-{j}.wav'; sf.write(f'{C}/{f}',allx[s:s+d*16000],16000,subtype='PCM_16'); t.append(f)
json.dump(out,open(E+'/noise.json','w')); json.dump(t,open(E+'/timing.json','w'))
every=man+out; json.dump([m['file'] for m in every],open(E+'/all.json','w')); json.dump(every,open(E+'/every.json','w')); print(len(every),len(t),round(len(allx)/16000))
