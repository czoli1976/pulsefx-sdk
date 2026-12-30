# Builds noisy-speech-48k.wav / clean-speech-48k.wav. Needs numpy + ffmpeg. Run from audio-samples/.
import numpy as np, wave, subprocess
def dec(p):
    return np.frombuffer(subprocess.run(['ffmpeg','-loglevel','error','-i',p,'-ac','1','-ar','48000','-f','f32le','-'],capture_output=True,check=True).stdout,np.float32)
sr=48000; s=dec('src/look_teasdale_amd_64kb.mp3'); crisps=dec('src/noise_freesound_573577.wav')
sp=s[:18*sr]; sp=sp/np.max(np.abs(sp))*0.5
clean=np.concatenate([np.zeros(int(1.5*sr),np.float32),sp,np.zeros(sr,np.float32)]); L=len(clean)
rng=np.random.default_rng(20261128)
# synthetic stationary "fan / room" noise: pink noise (1/f, via FFT shaping) + a 100 Hz hum with harmonics. Generated here, no licence.
W=np.fft.rfft(rng.standard_normal(L)); f=np.fft.rfftfreq(L,1/sr); W[1:]/=np.sqrt(f[1:]); W[0]=0; pink=np.fft.irfft(W,L)
t=np.arange(L)/sr; hum=sum(np.sin(2*np.pi*100*k*t)/k for k in (1,2,3))
fan=pink/np.std(pink)+0.15*hum/np.std(hum)
cr=np.tile(crisps,int(np.ceil(L/len(crisps))))[:L]
act=np.abs(clean)>1e-4; ps=np.mean(clean[act]**2)
def at(n,snr): return n*np.sqrt(ps/(np.mean(n**2)*10**(snr/10)))
noisy=clean+at(fan,5.0)+at(cr,15.0)
pk=np.max(np.abs(noisy)); noisy=noisy/pk*0.8; clean=clean/pk*0.8
def wr(p,x):
    w=wave.open(p,'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes((np.clip(x,-1,1)*32767).astype('<i2').tobytes()); w.close()
wr('noisy-speech-48k.wav',noisy); wr('clean-speech-48k.wav',clean); print('ok',L/sr)
