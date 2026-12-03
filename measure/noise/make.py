# Sound with nobody talking: 7 kinds, 4 levels, 3 lengths, 3 seeds = 252. And real clips turned down.
import json,numpy as np,soundfile as sf,os
E=os.path.dirname(os.path.abspath(__file__)); R=16000; rng=np.random.default_rng(716)
def colour(n,p):
    f=np.fft.rfft(rng.standard_normal(n)); k=np.maximum(np.fft.rfftfreq(n,1/R),40); return np.fft.irfft(f/k**p,n)
def hum(n):
    t=np.arange(n)/R; b=rng.choice([50,60]); return sum(np.sin(2*np.pi*b*h*t+rng.uniform(0,6))/h for h in range(1,9))+.05*colour(n,0)
def keys(n):
    y=.01*colour(n,0); at=0
    while True:
        at+=int(R*rng.uniform(.08,.4))
        if at+800>=n: return y
        y[at:at+800]+=rng.uniform(.4,1)*rng.standard_normal(800)*np.exp(-np.arange(800)/rng.uniform(60,160))
def breath(n):
    t=np.arange(n)/R; return colour(n,.4)*np.maximum(.03,np.sin(2*np.pi*t/rng.uniform(2.2,4)+rng.uniform(0,6)))**2
def thumps(n):
    y=.01*colour(n,1)/1e-2*1e-2; 
    for _ in range(max(1,n//R)):
        a=rng.integers(0,n-4000); t=np.arange(4000)/R; y[a:a+4000]+=np.sin(2*np.pi*rng.uniform(60,220)*t)*np.exp(-t*rng.uniform(15,40))
    return y
K={'white':lambda n:colour(n,0),'room':lambda n:colour(n,.5),'fan':lambda n:colour(n,.9),'hum':hum,'keys':keys,'breath':breath,'thumps':thumps}
out=[]
for k,fn in K.items():
  for db in (-60,-50,-40,-30):
    for d in (1,3,8):
      for s in range(3):
        x=fn(d*R); x=x/np.sqrt((x**2).mean())*10**(db/20); f=f'{k}{db}-{d}s-{s}.wav'; sf.write(f'{E}/clips/{f}',np.clip(x,-1,1),R,subtype='PCM_16'); out.append({'file':'noise/clips/'+f,'set':'noise','kind':k,'db':db,'dur':d,'ref':''})
every=json.load(open(E+'/../q/every.json'))
for m in every: out.append({**m,'file':'q/clips/'+m['file']})
for m in [m for m in every if m['set'] in('command','synth')]+[m for m in every if m['set']=='read'][:30]:
  x,_=sf.read(E+'/../q/clips/'+m['file'],dtype='float64')
  for g in (20,30):
    f=f"soft{g}-{m['file']}"; y=x*10**(-g/20)+rng.standard_normal(len(x))*10**(-70/20); sf.write(f'{E}/clips/{f}',y,R,subtype='PCM_16'); out.append({**m,'file':'noise/clips/'+f,'set':f'soft{g}'})
json.dump(out,open(E+'/list.json','w')); import collections; print(collections.Counter(m['set'] for m in out))
