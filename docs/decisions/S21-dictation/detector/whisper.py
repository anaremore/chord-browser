# Whispered speech, made by computer: real clips with the voice's buzz taken out and breath put in its place (linear prediction, order 18),
# tilted as a whisper is, at the clip's own level, 10 and 20 dB softer, with a room's noise under it. And macOS's Whisper voice.
import json,os,subprocess,numpy as np,soundfile as sf
E=os.path.dirname(os.path.abspath(__file__)); R=16000; rng=np.random.default_rng(733)
def lpc(x,n=18):
    r=np.correlate(x,x,'full')[len(x)-1:len(x)+n]; r[0]=r[0]*1.0001+1e-9; a=np.zeros(n+1); a[0]=1; e=r[0]
    for i in range(1,n+1):
        k=-(r[i]+np.dot(a[1:i],r[i-1:0:-1]))/e; b=a.copy(); b[1:i]=a[1:i]+k*a[i-1:0:-1]; b[i]=k; a=b; e*=1-k*k
    return a,max(e,0)
def whisper(x):
    x=np.append(x[0],x[1:]-.97*x[:-1]); N,H=512,128; w=np.hanning(N); y=np.zeros(len(x)+N)
    for at in range(0,len(x)-N,H):
        a,e=lpc(x[at:at+N]*w); g=np.sqrt(e/N); ex=rng.standard_normal(N)*g; out=np.zeros(N); 
        for i in range(N): out[i]=ex[i]-np.dot(a[1:min(i,18)+1],out[i-1::-1][:min(i,18)] if i else [])
        y[at:at+N]+=out*w
    # The tilt goes back only in part: a whisper has little below 500 Hz.
    z=np.zeros_like(y); p=0
    for i,v in enumerate(y): p=v+.6*p; z[i]=p
    return z[:len(x)]
every=json.load(open(E+'/../q/every.json')); out=[]
for m in [m for m in every if m['set']=='command'][:40]+[m for m in every if m['set']=='accent'][:15]+[m for m in every if m['set']=='read'][:15]:
    x,_=sf.read(E+'/../q/clips/'+m['file'],dtype='float64'); x=x[:10*R]; y=whisper(x); rms=np.sqrt((x**2).mean())
    for soft in (0,20):
        z=y/np.sqrt((y**2).mean())*rms*10**(-soft/20)+rng.standard_normal(len(y))*10**(-75/20); f=f'whisper{soft}-{m["file"]}'; sf.write(f'{E}/clips/{f}',np.clip(z,-1,1),R,subtype='PCM_16'); out.append({**m,'file':'whisper/clips/'+f,'set':f'whisper{soft}','whole':len(x)<10*R})
S=['Yes.','No.','Open the settings.','What time is it there?','Summarize this page.','Compare this with my other tabs.','Find me a hotel near the station.','Thank you.']
for i,t in enumerate(S):
    a=f'{E}/clips/t.aiff'; subprocess.run(['say','-v','Whisper','-o',a,t],check=True); f=f'say-{i}.wav'; subprocess.run(['afconvert','-f','WAVE','-d','LEI16@16000','-c','1',a,f'{E}/clips/{f}'],check=True); os.remove(a); out.append({'file':'whisper/clips/'+f,'set':'say','ref':t})
json.dump(out,open(E+'/list.json','w')); print(len(out))
