import {AudioPipeline, minLatencySamples} from '../pipeline.mjs';
import {IdentityEngine} from '../engines.mjs';
for (const eng of [new IdentityEngine({rate:48000,N:1024,H:512}), new IdentityEngine({rate:16000,N:512,H:256}), new IdentityEngine({rate:16000,N:512,H:128})]) {
  const p = new AudioPipeline({engine: eng, vad: null, vadOptions:{enabled:false}});
  const n = 48000; const x = new Float32Array(n); for (let i=0;i<n;i++) x[i]=Math.sin(2*Math.PI*440*i/48000)*0.5 + (eng.rate===48000 && i%4800===100?0.4:0);
  const y = new Float32Array(n); for (let o=0;o<n;o+=128) p.process(x.subarray(o,o+128), y.subarray(o,o+128));
  const A=p.latencySamples; let err=0; for (let k=A+4000;k<n;k++) err=Math.max(err,Math.abs(y[k]-x[k-A]));
  console.log(eng.rate,eng.N,eng.H,'A',A,'maxerr',err.toExponential(2),'missing',p.missingWet,'g',p.g, JSON.stringify(p.stats().model.frameMs));
}
