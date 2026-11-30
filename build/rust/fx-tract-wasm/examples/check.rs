use std::time::Instant;
fn main() {
    let path = std::env::args().nth(1).unwrap();
    let spec = std::env::args().nth(2).unwrap();
    let bytes = std::fs::read(&path).unwrap();
    let t = Instant::now();
    let mut m = match fx_tract_wasm::build(&bytes, &fx_tract_wasm::parse_shapes(&spec)) {
        Ok(m) => m, Err(e) => { println!("LOAD FAILED: {:?}", e); std::process::exit(1) }
    };
    println!("load+optimise {:.1} ms; ops: {}", t.elapsed().as_secs_f64()*1e3, m.op_census());
    let n: usize = std::env::var("RUNS").ok().and_then(|v| v.parse().ok()).unwrap_or(500); let mut ts = vec![];
    for k in 0..n { for x in m.input_mut(0).iter_mut() { *x = 0.01 * ((k % 7) as f32 + 1.0); }
        let t = Instant::now(); m.run().unwrap(); ts.push(t.elapsed().as_secs_f64()*1e3);
        // feed state back (Mezon: out1->in1, out2->in2)
        let ni = 3.min(m.output(0).len()); let _ = ni;
    }
    ts.sort_by(|a,b| a.partial_cmp(b).unwrap());
    println!("runs {} p50 {:.3} ms p99 {:.3} ms; out0 len {} first {:?}", n, ts[n/2], ts[n*99/100], m.output(0).len(), &m.output(0)[..4.min(m.output(0).len())]);
}
