// Exact minimum fixed latency per model rate / frame / hop, measured with an identity model at block sizes 128, 1 and 77, against minLatencySamples().
import {AudioPipeline, minLatencySamples} from '../pipeline.mjs';
import {IdentityEngine} from '../engines.mjs';
const x=Float32Array.from({length:40000},(_,i)=>Math.sin(i*0.02));
for (const [rate,N,H] of [[48000,1024,512],[16000,512,256],[16000,512,128],[8000,160,80],[8000,256,128]]) for (const q of [128, 1, 77]) {
  let lo=0; for (let A=minLatencySamples({rate,N,H})+60; A>0; A--) { const p=new AudioPipeline({engine:new IdentityEngine({rate,N,H}),vadOptions:{enabled:false}}); p.lane.A=A;
    const y=new Float32Array(x.length); for(let o=0;o<x.length;o+=q) p.process(x.subarray(o,o+q),y.subarray(o,o+q));
    let err=0; for(let k=A+8000;k<x.length;k++) err=Math.max(err,Math.abs(y[k]-x[k-A])); if (p.stats().missingWet>0||err>1e-3||p.g!==1) { lo=A+1; break; } }
  console.log(rate,N,H,'block',q,'formula',minLatencySamples({rate,N,H}),'empirical min',lo);
}
