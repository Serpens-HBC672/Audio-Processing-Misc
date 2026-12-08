"""Original deterministic fixtures, no third-party recordings. Requires Python + ffmpeg."""
import math, random, array, wave, subprocess, json, sys
from pathlib import Path
D=Path(sys.argv[1]);D.mkdir(parents=True,exist_ok=True)
S=44100; T=12; r=random.Random(420)
N=[(60,.5,.1),(62,.9,.125),(64,1.3,.15),(65,1.7,.25),
   (67,2.2,.17),(67,2.55,.17),(48,3,.75),(60,3,.52),(64,3,.42),(67,3,.36),
   (72,4.78,.36),(52,5.2,.55),(64,5.2,.45),(67,5.2,.35),(71,5.2,.32),(74,6.37,.3),
   (43,7,.66),(55,7,.48),(62,7,.4),(67,7,.31),(69,8.02,.17),(71,9.85,.39),(60,10.55,.9)]
x=[0.]*(S*T); other=x.copy()
def add(a,m,t,d,g,flavor=0):
 f=440*2**((m-69)/12)
 s=int(t*S); n=int((d+.10)*S)
 for j in range(min(n,len(a)-s)):
  q=j/S
  z=2*math.pi*f*q
  env=min(1,q/.007)*math.exp(-q*(3 if flavor==0 else 1.5))*math.exp(-max(0,q-d)*65)
  a[s+j]+=g*env*(math.sin(z)+.31*math.sin(z*2.004)+.14*math.sin(z*3.014)+.05*math.sin(z*4.032))
for m,t,d in N:add(x,m,t,d,.15)
for b in range(17):
 t=.35+b*.62
 add(other,36+(b%4)*2,t,.45,.12,1)
 add(other,77+(b%5),t+.17,.2,.075,1)
 for j in range(1400):other[int(t*S)+j]+=.11*r.uniform(-1,1)*math.exp(-j/340)
def wav(path,channels):
 with wave.open(str(path),'wb') as w:
  w.setparams((len(channels),2,S,0,'NONE','not compressed'))
  w.writeframes(array.array('h',(round(32767*max(-1,min(1,v))) for row in zip(*channels) for v in row)).tobytes())
wav(D/'solo.wav',[x]); wav(D/'anti.wav',[x,[-s for s in x]])
wav(D/'band.wav',[[x[i]+other[i] for i in range(len(x))]])
# Spoken vocal is a reproducible interference fixture, not singing or commercial music.
subprocess.run(['ffmpeg','-v','error','-y','-i',str(D/'band.wav'),'-f','lavfi','-i','flite=text=Sing this little phrase above the piano line. The music goes on until the morning:voice=slt','-filter_complex','[1:a]volume=0.55,adelay=700[v];[0:a][v]amix=inputs=2:duration=first:normalize=0','-ac','1','-ar',str(S),str(D/'mix.wav')],check=True)
for f in ('solo','mix','anti'):
 subprocess.run(['ffmpeg','-v','error','-y','-i',str(D/(f+'.wav')),'-c:a','libmp3lame','-q:a','3',str(D/(f+'.mp3'))],check=True)
(D/'reference.json').write_text(json.dumps([dict(midi=m,start=t,dur=d) for m,t,d in N]))
# SMF key-down truth, with 1000 ticks/sec at 120 BPM and exact listed gates.
def vl(n):
 v=[n&127];n>>=7
 while n:v.insert(0,(n&127)|128);n>>=7
 return bytes(v)
import struct
E=sorted([(round(t*1000),1,m) for m,t,d in N]+[(round((t+d)*1000),0,m) for m,t,d in N])
b=b'\x00\xff\x51\x03\x07\xa1\x20';last=0
for t,on,m in E:b+=vl(t-last)+bytes([0x90 if on else 0x80,m,92 if on else 0]);last=t
b+=b'\x00\xff\x2f\x00'
(D/'reference.mid').write_bytes(b'MThd'+struct.pack('>IHHH',6,0,1,500)+b'MTrk'+struct.pack('>I',len(b))+b)
header=b'\x00\xff\x58\x04\x06\x03\x18\x08\x00\xff\x59\x02\x02\x01'+b[:-4]+vl(120)+b'\xff\x51\x03\x09\x27\xc0\x00\xff\x2f\x00'
(D/'metadata.mid').write_bytes(b'MThd'+struct.pack('>IHHH',6,0,1,500)+b'MTrk'+struct.pack('>I',len(header))+header)
