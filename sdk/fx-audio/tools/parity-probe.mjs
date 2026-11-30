import fs from 'node:fs';
import {loadTract} from '../../fx-inference/tract-cpu.mjs';
const W='/workspace/fx-audio-check', WT='/workspace/fx-demo3/prototype/weights/audio/';
const f32=p=>{const b=fs.readFileSync(p);return new Float32Array(b.buffer,b.byteOffset,b.byteLength/4);};
const t=await loadTract(fs.readFileSync('/workspace/fx-demo3/prototype/wasm/fx_tract_wasm.wasm'));
// Silero op15
{ const m=t.load(fs.readFileSync(WT+'silero_vad_16k_op15_sr16k.onnx'),[[1,576],[2,1,128]]);
  const x=f32(W+'/silero/work/test10.f32'), ref=f32(W+'/silero/work/ort_silero_vad_16k_op15.onnx.f32');
  console.log('silero in',x.length,'ref',ref.length, 'outputs?');
  const n=Math.min(ref.length, Math.floor(x.length/512)); let st=new Float32Array(256), ctx=new Float32Array(64), md=0, ts=[];
  for(let i=0;i<n;i++){const inp=m.input(0); inp.set(ctx,0); inp.set(x.subarray(i*512,i*512+512),64); m.input(1).set(st);
    const t0=performance.now(); m.run(); ts.push(performance.now()-t0); const p=m.output(0)[0]; st=m.output(1).slice(); ctx=x.slice(i*512+448,i*512+512); md=Math.max(md,Math.abs(p-ref[i]));}
  ts.sort((a,b)=>a-b); console.log('silero chunks',n,'max|dp|',md,'median ms',ts[n>>1].toFixed(3),'p95',ts[Math.floor(n*.95)].toFixed(3)); }
// GTCRN with reset per frame vs without
for (const reset of [false,true]) { const m=t.load(fs.readFileSync(WT+'gtcrn_simple.onnx'),[[1,257,1,2],[2,1,16,16,33],[2,3,1,1,16],[2,1,33,16]]);
  const feat=f32(W+'/work/gtcrn_mix.bin'), ref=f32(W+'/work/gtcrn_gtcrn_simple_cpu.0.bin'); const nf=feat.length/514;
  let c=new Float32Array(2*16*16*33),tr=new Float32Array(2*3*16),ic=new Float32Array(2*33*16), md=0, mx=0, ts=[];
  for(let i=0;i<nf;i++){ if(reset) m.reset(); m.input(0).set(feat.subarray(i*514,i*514+514)); m.input(1).set(c); m.input(2).set(tr); m.input(3).set(ic);
    const t0=performance.now(); m.run(); ts.push(performance.now()-t0); const o=m.output(0); for(let k=0;k<514;k++){md=Math.max(md,Math.abs(o[k]-ref[i*514+k])); mx=Math.max(mx,Math.abs(ref[i*514+k]));}
    c=m.output(1).slice(); tr=m.output(2).slice(); ic=m.output(3).slice(); }
  ts.sort((a,b)=>a-b); console.log('gtcrn reset',reset,'frames',nf,'maxdiff vs native tract',md.toExponential(2),'peak',mx.toFixed(2),'median ms',ts[nf>>1].toFixed(3)); m.drop(); }
// FE 48k t
for (const name of ['t','b']) { const ins=[[1,513,1,2]]; const m0=null;
  const feat=f32(W+`/work/fe_k48_${name}_in.bin`), ref=f32(W+`/work/fe_k48_${name}_cpu.0.bin`); console.log('fe',name,feat.length/1026);
}
