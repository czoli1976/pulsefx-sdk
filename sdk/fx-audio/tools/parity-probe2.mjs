import fs from 'node:fs';
import {loadTract} from '../../fx-inference/tract-cpu.mjs';
const W='/workspace/fx-audio-check', WT='/workspace/fx-demo3/prototype/weights/audio/';
const f32=p=>{const b=fs.readFileSync(p);return new Float32Array(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength));};
const t=await loadTract(fs.readFileSync('/workspace/fx-demo3/prototype/wasm/fx_tract_wasm.wasm'));
function stream(file, shapes, feed, ref, frameLen, reset){ const m=t.load(fs.readFileSync(WT+file),shapes); const nf=feed.length/frameLen;
  let st=shapes.slice(1).map(s=>new Float32Array(s.reduce((a,b)=>a*b,1))); let md=0,mx=0,ts=[];
  for(let i=0;i<nf;i++){ if(reset) m.reset(); m.input(0).set(feed.subarray(i*frameLen,(i+1)*frameLen)); st.forEach((s,j)=>m.input(j+1).set(s));
    const t0=performance.now(); m.run(); ts.push(performance.now()-t0); const o=m.output(0); const ol=ref.length/nf;
    for(let k=0;k<ol;k++){md=Math.max(md,Math.abs(o[k]-ref[i*ol+k])); mx=Math.max(mx,Math.abs(ref[i*ol+k]));} st=st.map((_,j)=>m.output(j+1).slice()); }
  ts.sort((a,b)=>a-b); m.drop(); return `${file} reset=${reset} frames ${nf} maxdiff ${md.toExponential(2)} peak ${mx.toFixed(3)} median ${ts[nf>>1].toFixed(3)} ms p95 ${ts[Math.floor(nf*.95)].toFixed(3)}`; }
for (const r of [false,true]) {
 console.log(stream('fastenhancer_t_spec_48k.onnx',[[1,513,1,2],[1,24,20],[1,24,20]],f32(W+'/work/fe_k48_t_in.bin'),f32(W+'/work/fe_k48_t_cpu.0.bin'),1026,r));
 console.log(stream('fastenhancer_b_spec_48k.onnx',[[1,513,1,2],[1,36,36],[1,36,36],[1,36,36]],f32(W+'/work/fe_k48_b_in.bin'),f32(W+'/work/fe_k48_b_cpu.0.bin'),1026,r));
 console.log(stream('dtln_model_1.onnx',[[1,1,257],[1,2,128,2]],f32(W+'/work/dtln_mag.bin'),f32(W+'/work/dtln_m1_cpu.0.bin'),257,r));
 console.log(stream('dtln_model_2.onnx',[[1,1,512],[1,2,128,2]],f32(W+'/work/dtln_est.bin'),f32(W+'/work/dtln_m2_cpu.0.bin'),512,r));
}
