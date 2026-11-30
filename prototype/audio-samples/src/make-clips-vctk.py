# Builds the two VCTK-based sample clips + samples.json (measured bandwidths). Run from audio-samples/ with numpy, scipy, soundfile.
#   noisy-vctk-fullband-48k.wav : VCTK p225 (48 kHz studio, CC BY 4.0), 6 utterances, + noise at 5 dB SNR
#   noisy-vctk-16k-48k.wav      : the SAME speech resampled to 16 kHz (genuinely 8 kHz-band speech), + the SAME noise at the SAME SNR
# Noise recipe is the one used for noisy-speech-48k.wav (src/make-clip.py): synthetic pink noise + 100 Hz hum (5 dB SNR) and
# the freesound #573577 crisps (CC0, 15 dB SNR), both full-band. SNR = speech-active power vs noise power.
import numpy as np, wave, soundfile as sf, json
from scipy.signal import resample_poly, welch
sr=48000
ids=[1,2,4,5,6,7]
parts=[sf.read(f'src/p225_{i:03d}_mic1.flac')[0].astype(np.float32) for i in ids]
gap=np.zeros(int(0.35*sr),np.float32)
sp=np.concatenate([x for p in parts for x in (p,gap)])[:-len(gap)]
sp=sp/np.max(np.abs(sp))*0.5
sp16=resample_poly(sp,1,3).astype(np.float32)               # genuine 16 kHz speech
sp16_48=resample_poly(sp16,3,1).astype(np.float32)           # back to a 48 kHz container (band-limited at 8 kHz)
lead,tail=np.zeros(int(1.5*sr),np.float32),np.zeros(sr,np.float32)
def wrap(x): return np.concatenate([lead,x,tail])
crisps,_=sf.read('src/noise_freesound_573577.wav'); crisps=crisps.astype(np.float32)
if crisps.ndim>1: crisps=crisps.mean(1)
L=len(wrap(sp)); rng=np.random.default_rng(20261128)
W=np.fft.rfft(rng.standard_normal(L)); f=np.fft.rfftfreq(L,1/sr); W[1:]/=np.sqrt(f[1:]); W[0]=0; pink=np.fft.irfft(W,L)
t=np.arange(L)/sr; hum=sum(np.sin(2*np.pi*100*k*t)/k for k in (1,2,3))
fan=pink/np.std(pink)+0.15*hum/np.std(hum)
cr=np.tile(crisps,int(np.ceil(L/len(crisps))))[:L]
def mix(speech):
    clean=wrap(speech); act=np.abs(clean)>1e-4; ps=np.mean(clean[act]**2)
    at=lambda n,snr: n*np.sqrt(ps/(np.mean(n**2)*10**(snr/10)))
    noise=at(fan,5.0)+at(cr,15.0); noisy=clean+noise
    pk=np.max(np.abs(noisy)); return noisy/pk*0.8, clean/pk*0.8, noise/pk*0.8
def wr(p,x,rate=sr):
    w=wave.open(p,'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate); w.writeframes((np.clip(x,-1,1)*32767).astype('<i2').tobytes()); w.close()
out={}
for name,speech in (('fullband',sp),('16k',sp16_48)):
    noisy,clean,noise=mix(speech); wr(f'noisy-vctk-{name}-48k.wav',noisy); wr(f'clean-vctk-{name}-48k.wav',clean); out[name]=(noisy,clean,noise)
wr('clean-vctk-16k-native.wav',resample_poly(out['16k'][1],1,3),16000)   # the clean 16 kHz speech at its native rate, for reference
# --- measured bandwidth: long-term PSD of speech-active frames (clean), 1 kHz bands; "bandwidth" = highest band within 60 dB of the peak band
def bw(x,rate=sr,floor=40):
    fr=int(0.02*rate); n=len(x)//fr; r=np.sqrt(np.mean(x[:n*fr].reshape(n,fr)**2,1)); keep=np.repeat(r>r.max()*10**(-30/20),fr)
    y=x[:n*fr][keep]; fq,P=welch(y,rate,nperseg=4096)
    tot=P.sum(); ab=lambda fc: float(10*np.log10(P[fq>=fc].sum()/tot+1e-30))
    top=next((fc/1000 for fc in np.arange(500,rate/2+1,500) if ab(fc)<=-floor),rate/2000)
    return {'bandwidthKHz':float(top),'energyAboveDb':{str(k):round(ab(k*1000),1) for k in (8,12,16,20)}}
libri=sf.read('clean-speech-48k.wav')[0].astype(np.float32); noise_only=out['fullband'][2][int(0.2*sr):int(1.3*sr)]
meta={'method':'speech-active 20 ms frames (within 30 dB of the loudest), Welch PSD; bandwidth = lowest frequency (500 Hz steps) above which the speech holds <= -40 dB of its total energy; energyAboveDb = energy above that frequency relative to total, dB',
 'clips':{
  'vctk-fullband':{'file':'noisy-vctk-fullband-48k.wav','fileRateHz':48000,'speech':bw(out['fullband'][1]),'source':'VCTK 0.92 p225 mic1 (studio, 96 kHz -> 48 kHz), CC BY 4.0'},
  'vctk-16k':{'file':'noisy-vctk-16k-48k.wav','fileRateHz':48000,'speech':bw(out['16k'][1]),'speechNativeRateHz':16000,'source':'same VCTK speech resampled to 16 kHz (8 kHz band), CC BY 4.0 (derived)'},
  'librivox':{'file':'noisy-speech-48k.wav','fileRateHz':48000,'speech':bw(libri),'source':'LibriVox "The Look" (MP3 source), public domain'}},
 'noise':bw(noise_only)}
json.dump(meta,open('samples.json','w'),indent=1); print(json.dumps(meta,indent=1))
