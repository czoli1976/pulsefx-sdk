//! ONNX -> decluttered, optimised Tract NNEF (.nnef.tgz).
//! nnef-export <in.onnx> <out.nnef.tgz> [shape-spec]
//! A shape-spec that contains S is pulsed (symbol S, pulse length 1).
//! Prints the concrete input shapes, then MAX_ABS <diff> against the ONNX plan.
use std::io::Write;
use tract_onnx::prelude::*;
use tract_pulse::model::PulsedModelExt;
use tract_onnx_opl::WithOnnx;
use tract_pulse::WithPulse;

fn main() {
    if let Err(err) = run() {
        eprintln!("nnef-export: {err:?}");
        std::process::exit(1);
    }
}

fn run() -> TractResult<()> {
    let mut args = std::env::args().skip(1);
    let input = args.next().ok_or_else(|| anyhow("need input.onnx"))?;
    if input == "--parity" {
        let onnx = args.next().ok_or_else(|| anyhow("need onnx"))?;
        let nnef_path = args.next().ok_or_else(|| anyhow("need nnef"))?;
        let spec = args.next().unwrap_or_default();
        let bytes = std::fs::read(&onnx)?;
        let onnx_model = if spec.split([',', ';']).any(|d| d.trim() == "S") {
            pulse(&bytes, &spec)?
        } else if spec.is_empty() {
            let mut model = tract_onnx::onnx()
                .with_ignore_value_info(true)
                .with_ignore_output_shapes(true)
                .model_for_read(&mut std::io::Cursor::new(bytes.as_slice()))?
                .into_typed()?;
            model.declutter()?;
            model
        } else {
            fixed(&bytes, &spec)?
        };
        let nnef = tract_nnef::nnef().with_onnx().with_pulse();
        let loaded = nnef.model_for_path(&nnef_path)?.into_optimized()?;
        let optimized = onnx_model.into_optimized()?;
        let diff = max_abs(&optimized, &loaded)?;
        println!("MAX_ABS {diff} {nnef_path}");
        return Ok(());
    }
    let output = args.next().ok_or_else(|| anyhow("need output.nnef.tgz"))?;
    let spec = args.next().unwrap_or_default();
    let bytes = std::fs::read(&input)?;
    if let Some(rest) = spec.strip_prefix("rvm:") {
        return export_rvm(&bytes, &output, rest, args.next().unwrap_or_default());
    }
    let decluttered = if spec.split([',', ';']).any(|d| d.trim() == "S") {
        pulse(&bytes, &spec)?
    } else if spec.is_empty() {
        let mut model = tract_onnx::onnx()
            .with_ignore_value_info(true)
            .with_ignore_output_shapes(true)
            .model_for_read(&mut std::io::Cursor::new(bytes.as_slice()))?
            .into_typed()?;
        model.declutter()?;
        model
    } else {
        fixed(&bytes, &spec)?
    };
    let optimized = decluttered.clone().into_optimized()?;
    let nnef = tract_nnef::nnef().with_pulse();
    // The optimised kernels (LazyIm2col, OptMaxByScalar, ...) have no NNEF serializer.
    // Dump the optimised graph when it writes, otherwise the decluttered graph.
    let (stage, to_dump) = match write_vec(&nnef, &optimized) {
        Ok(_) => ("optimized", optimized.clone()),
        Err(err) => {
            println!("OPTIMIZED_NOT_SERIALIZABLE {err}");
            ("decluttered", decluttered)
        }
    };
    let file = std::fs::File::create(&output)?;
    let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    nnef.write_to_tar(&to_dump, encoder)?.finish()?;
    let loaded = nnef.model_for_path(&output)?.into_optimized()?;
    let shapes = concrete_inputs(&loaded)?;
    println!("STAGE {stage}");
    println!("{}", shapes.join(";"));
    let mut side = std::fs::File::create(format!("{output}.shapes"))?;
    writeln!(side, "{}", shapes.join(";"))?;
    let diff = max_abs(&optimized, &loaded)?;
    println!("MAX_ABS {diff}");
    Ok(())
}

fn write_vec(nnef: &tract_nnef::internal::Nnef, model: &TypedModel) -> TractResult<Vec<u8>> {
    let mut buf = Vec::new();
    let encoder = flate2::write::GzEncoder::new(&mut buf, flate2::Compression::default());
    nnef.write_to_tar(model, encoder)?.finish()?;
    Ok(buf)
}

/// `rvm:<ratio>` keeps H and W symbolic. `rvm:<ratio>@<width>x<height>` fixes them.
/// The optional fourth argument is `640x360,1280x720`: resolutions to compare.
fn export_rvm(bytes: &[u8], output: &str, spec: &str, checks: String) -> TractResult<()> {
    if spec == "var" || spec.starts_with("var@") {
        return export_rvm_var(bytes, output, checks);
    }
    let (ratio_text, hw) = spec.split_once('@').map(|(r, hw)| (r, Some(hw))).unwrap_or((spec, None));
    let hw = hw.map(parse_hw).transpose()?;
    // Same value the page passes: f64 `min(512 / long side, 1)`, then the f32 wasm argument.
    let ratio: f32 = if ratio_text == "auto" {
        let (w, h) = hw.ok_or_else(|| anyhow("rvm:auto needs WxH"))?;
        auto_ratio(w, h)
    } else if let Some(src) = ratio_text.strip_prefix("from:") {
        let (w, h) = parse_hw(src)?;
        auto_ratio(w, h)
    } else {
        ratio_text.parse().map_err(|_| anyhow("bad RVM ratio"))?
    };
    let prepared = rvm_graph(bytes, ratio, hw)?;
    let nnef = tract_nnef::nnef().with_onnx().with_pulse();
    // Symbolic H/W is written before declutter so the downsample scale stays a
    // tensor the loader can replace. If that Resize will not serialise, fall
    // back to the decluttered graph (ratio folded into the shape formulas).
    let (stage, to_dump) = if hw.is_none() {
        match write_vec(&nnef, &prepared) {
            Ok(_) => ("symbolic", prepared),
            Err(err) => {
                println!("SYMBOLIC_NOT_SERIALIZABLE {err}");
                let mut decluttered = prepared;
                decluttered.declutter()?;
                ("symbolic-decluttered", decluttered)
            }
        }
    } else {
        match prepared.clone().into_optimized() {
            Ok(optimized) => match write_vec(&nnef, &optimized) {
                Ok(_) => ("optimized", optimized),
                Err(err) => {
                    println!("OPTIMIZED_NOT_SERIALIZABLE {err}");
                    ("decluttered", prepared)
                }
            },
            Err(err) => {
                println!("OPTIMIZE_FAILED {err}");
                ("decluttered", prepared)
            }
        }
    };
    let file = std::fs::File::create(output)?;
    let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    nnef.write_to_tar(&to_dump, encoder)?.finish()?;
    let loaded = nnef.model_for_path(output)?;
    println!("STAGE {stage}");
    println!("RATIO {ratio}");
    println!("SYMBOLIC {}", loaded.symbols.all_symbols().iter().map(|s| s.to_string()).collect::<Vec<_>>().join(","));
    let points: Vec<(usize, usize)> = if checks.is_empty() {
        hw.into_iter().collect()
    } else {
        checks.split(',').filter(|s| !s.is_empty()).map(parse_hw).collect::<TractResult<_>>()?
    };
    for (w, h) in points {
        let onnx = rvm_graph(bytes, ratio, Some((w, h)))?.into_optimized()?;
        let nnef_model = concretize(&loaded, w, h)?.into_optimized()?;
        // Four frames. Frame 0 starts from zeros (what the runtime feeds). Later frames
        // carry each side's own recurrent outputs, so a state error can accumulate.
        report_rvm_sequence(&onnx, &nnef_model, w, h, 4)?;
    }
    Ok(())
}

const RVM_OUT: [&str; 6] = ["fgr", "pha", "r1o", "r2o", "r3o", "r4o"];

/// Same source frames, zeros then each model's own recurrent outputs. Prints one
/// max-abs line per output over the whole sequence.
fn report_rvm_sequence(onnx_model: &TypedModel, nnef_model: &TypedModel, w: usize, h: usize, frames: usize) -> TractResult<()> {
    let a = onnx_model.clone().into_runnable()?;
    let b = nnef_model.clone().into_runnable()?;
    let n_in = a.model().input_outlets()?.len();
    let n_out = a.model().output_outlets()?.len();
    let mut state_a = Vec::new();
    for i in 1..n_in {
        let outlet = a.model().input_outlets()?[i];
        let fact = a.model().outlet_fact(outlet)?;
        let shape = fact.shape.as_concrete().ok_or_else(|| anyhow("rvm state is not concrete"))?;
        state_a.push(Tensor::zero_dt(fact.datum_type, shape)?);
    }
    let mut state_b = state_a.clone();
    let mut maxes = vec![0f32; n_out];
    let mut rng = 0x12345678u32;
    for _frame in 0..frames {
        let src_outlet = a.model().input_outlets()?[0];
        let src_fact = a.model().outlet_fact(src_outlet)?;
        let src_shape = src_fact.shape.as_concrete().ok_or_else(|| anyhow("rvm src is not concrete"))?;
        let n = src_shape.iter().product::<usize>();
        let mut v = vec![0f32; n];
        for x in &mut v {
            rng = rng.wrapping_mul(1103515245).wrapping_add(12345);
            *x = (rng as f32 / u32::MAX as f32) - 0.5;
        }
        let src = Tensor::from_shape(src_shape, &v)?.cast_to_dt(src_fact.datum_type)?.into_owned();
        let mut inputs_a = TVec::new();
        let mut inputs_b = TVec::new();
        inputs_a.push(src.clone().into());
        inputs_b.push(src.into());
        for st in &state_a {
            inputs_a.push(st.clone().into());
        }
        for st in &state_b {
            inputs_b.push(st.clone().into());
        }
        let ya = a.run(inputs_a)?;
        let yb = b.run(inputs_b)?;
        for (i, (oa, ob)) in ya.iter().zip(yb.iter()).enumerate() {
            let fa = f32s(oa)?;
            let fb = f32s(ob)?;
            let mut m = 0f32;
            for (u, v) in fa.iter().zip(fb.iter()) {
                m = m.max((u - v).abs());
            }
            maxes[i] = maxes[i].max(m);
        }
        // fgr, pha, then the recurrent outputs in input order. Each side carries its own.
        let skip = n_out.saturating_sub(state_a.len());
        for (s, y) in state_a.iter_mut().zip(ya.iter().skip(skip)) {
            let tensor = y.clone().into_tensor();
            *s = tensor.cast_to_dt(s.datum_type())?.into_owned();
        }
        for (s, y) in state_b.iter_mut().zip(yb.iter().skip(skip)) {
            let tensor = y.clone().into_tensor();
            *s = tensor.cast_to_dt(s.datum_type())?.into_owned();
        }
    }
    for (i, m) in maxes.iter().enumerate() {
        let name = RVM_OUT.get(i).copied().unwrap_or("out");
        println!("MAX_ABS {w}x{h} {name} {m}");
    }
    Ok(())
}

/// One archive for every camera size and every downsample ratio. Recurrent maps
/// share the symbols the first runtime Resize mints (`resize`, `resize_0`).
fn export_rvm_var(bytes: &[u8], output: &str, checks: String) -> TractResult<()> {
    let mut model = tract_onnx::onnx()
        .with_ignore_value_info(true)
        .with_ignore_output_shapes(true)
        .model_for_read(&mut std::io::Cursor::new(bytes))?;
    let (src_dt, rec_dt) = input_dtypes(&model)?;
    let hsym = model.symbols.sym("H");
    let wsym = model.symbols.sym("W");
    let rh = model.symbols.sym("resize");
    let rw = model.symbols.sym("resize_0");
    let src_ix = input_ix(&model, "src")?;
    model.set_input_fact(
        src_ix,
        InferenceFact::dt_shape(datum(&src_dt)?, tvec![1.to_dim(), 3.to_dim(), hsym.to_dim(), wsym.to_dim()]),
    )?;
    let spec = [("r1i", 16usize, 2u64), ("r2i", 20, 4), ("r3i", 40, 8), ("r4i", 64, 16)];
    for (name, channels, stride) in spec {
        let ix = input_ix(&model, name)?;
        model.set_input_fact(
            ix,
            InferenceFact::dt_shape(
                datum(&rec_dt)?,
                tvec![
                    1.to_dim(),
                    channels.to_dim(),
                    rh.to_dim().div_ceil(stride),
                    rw.to_dim().div_ceil(stride),
                ],
            ),
        )?;
    }
    for o in 0..model.outputs.len() {
        model.set_output_fact(o, InferenceFact::default())?;
    }
    model.analyse(true)?;
    let mut typed = model.into_typed()?;
    // Full declutter while H and W are symbols rewrites einsum. StridedSlice is
    // the op that has no NNEF serializer, so lower only that one.
    lower_strided_slice(&mut typed)?;
    let nnef = tract_nnef::nnef().with_onnx().with_pulse();
    let file = std::fs::File::create(output)?;
    let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    nnef.write_to_tar(&typed, encoder)?.finish()?;
    let loaded = nnef.model_for_path(output)?;
    println!("STAGE var");
    println!(
        "SYMBOLIC {}",
        loaded.symbols.all_symbols().iter().map(|s| s.to_string()).collect::<Vec<_>>().join(",")
    );
    let points: Vec<(usize, usize)> = if checks.is_empty() {
        vec![(320, 180), (640, 360), (1280, 720), (1920, 1080)]
    } else {
        checks.split(',').filter(|s| !s.is_empty()).map(parse_hw).collect::<TractResult<_>>()?
    };
    for (w, h) in points {
        let ratio = auto_ratio(w, h);
        println!("AUTO {w}x{h} {ratio}");
        let onnx = rvm_graph(bytes, ratio, Some((w, h)))?.into_optimized()?;
        let mut nnef_model = specialize_rvm(&loaded, w, h, ratio)?;
        nnef_model.declutter()?;
        let nnef_model = nnef_model.into_optimized()?;
        report_rvm_sequence(&onnx, &nnef_model, w, h, 4)?;
    }
    Ok(())
}

fn specialize_rvm(model: &TypedModel, w: usize, h: usize, ratio: f32) -> TractResult<TypedModel> {
    let mut model = model.clone();
    let id = model.node_id_by_name("downsample_ratio")?;
    let old = OutletId::new(id, 0);
    let konst = model.add_const("downsample_ratio/value", tensor1(&[ratio]))?;
    for node in model.nodes_mut() {
        for input in node.inputs.iter_mut() {
            if *input == old {
                *input = konst;
            }
        }
    }
    model.inputs.retain(|input| input.node != id);
    let mut subs = std::collections::HashMap::new();
    let dh = (h as f32 * ratio) as i64;
    let dw = (w as f32 * ratio) as i64;
    if dh <= 0 || dw <= 0 {
        return Err(anyhow("RVM ratio collapses the frame"));
    }
    for sym in model.symbols.all_symbols() {
        let value = match sym.to_string().as_str() {
            "H" => h as i64,
            "W" => w as i64,
            "resize" => dh,
            "resize_0" => dw,
            _ => continue,
        };
        subs.insert(sym, value.to_dim());
    }
    model.set_symbols(&subs)
}

fn auto_ratio(w: usize, h: usize) -> f32 {
    let long = w.max(h) as f64;
    (512.0f64 / long).min(1.0) as f32
}

fn parse_hw(text: &str) -> TractResult<(usize, usize)> {
    let (w, h) = text.split_once('x').ok_or_else(|| anyhow("resolution is WxH"))?;
    Ok((w.parse().map_err(|_| anyhow("bad width"))?, h.parse().map_err(|_| anyhow("bad height"))?))
}

fn rvm_graph(bytes: &[u8], ratio: f32, hw: Option<(usize, usize)>) -> TractResult<TypedModel> {
    let mut model = tract_onnx::onnx()
        .with_ignore_value_info(true)
        .with_ignore_output_shapes(true)
        .model_for_read(&mut std::io::Cursor::new(bytes))?;
    let ratio_node = model.node_id_by_name("downsample_ratio")?;
    let ratio_ix = model.inputs.iter().position(|o| o.node == ratio_node)
        .ok_or_else(|| anyhow("downsample_ratio is not an input"))?;
    model.inputs.remove(ratio_ix);
    let value = tensor1(&[ratio]).into_arc_tensor();
    model.nodes[ratio_node].op = Box::new(tract_core::ops::konst::Const::new(value)?);
    model.nodes[ratio_node].outputs[0].fact = Default::default();
    let names = ["src", "r1i", "r2i", "r3i", "r4i"];
    // Encoder memories. Spatial size is the downsampled frame, then the stage stride.
    // Channels are the file's. Batch is 1 on every input: the ONNX dim_param `batch_size`
    // is a different symbol, and Concat_175 cannot unify it with Val(1).
    let spec = [(16usize, 2usize), (20, 4), (40, 8), (64, 16)];
    let (src_dt, rec_dt) = input_dtypes(&model)?;
    if let Some((w, h)) = hw {
        // ONNX Resize: `(n as f32 * ratio) as usize` (floor for a positive length).
        let down_w = (w as f32 * ratio) as usize;
        let down_h = (h as f32 * ratio) as usize;
        if down_w == 0 || down_h == 0 {
            return Err(anyhow("RVM ratio collapses the frame"));
        }
        let src_ix = input_ix(&model, "src")?;
        model.set_input_fact(src_ix, fact_shape(&src_dt, &[1, 3, h, w])?)?;
        for (i, (channels, stride)) in spec.iter().enumerate() {
            let ix = input_ix(&model, names[i + 1])?;
            let shape = [1, *channels, down_h.div_ceil(*stride), down_w.div_ceil(*stride)];
            model.set_input_fact(ix, fact_shape(&rec_dt, &shape)?)?;
        }
    } else {
        // One archive for every frame size at this ratio. Recurrent maps follow
        // scale_floor_dim (the same floor product Resize uses), then ceil stride.
        let hsym = model.symbols.sym("H");
        let wsym = model.symbols.sym("W");
        let src_ix = input_ix(&model, "src")?;
        model.set_input_fact(
            src_ix,
            InferenceFact::dt_shape(datum(&src_dt)?, tvec![1.to_dim(), 3.to_dim(), hsym.to_dim(), wsym.to_dim()]),
        )?;
        for (i, (channels, stride)) in spec.iter().enumerate() {
            let ix = input_ix(&model, names[i + 1])?;
            let dh = tract_core::ops::nn::resize::scale_floor_dim(&hsym.to_dim(), ratio)?.div_ceil(*stride as u64);
            let dw = tract_core::ops::nn::resize::scale_floor_dim(&wsym.to_dim(), ratio)?.div_ceil(*stride as u64);
            model.set_input_fact(
                ix,
                InferenceFact::dt_shape(datum(&rec_dt)?, tvec![1.to_dim(), (*channels).to_dim(), dh, dw]),
            )?;
        }
    }
    for o in 0..model.outputs.len() {
        model.set_output_fact(o, InferenceFact::default())?;
    }
    model.analyse(true)?;
    let mut typed = model.into_typed()?;
    // A symbolic frame must be dumped before declutter. Declutter folds the
    // downsample ratio into closed shape formulas, so a later R cannot be applied.
    if hw.is_some() {
        typed.declutter()?;
    }
    Ok(typed)
}

fn input_ix(model: &InferenceModel, name: &str) -> TractResult<usize> {
    let node = model.node_id_by_name(name)?;
    model.inputs.iter().position(|o| o.node == node).ok_or_else(|| anyhow(&format!("{name} is not an input")))
}

fn input_dtypes(model: &InferenceModel) -> TractResult<(String, String)> {
    let src = dtype_token(model.input_fact(input_ix(model, "src")?)?);
    let mut rec = None;
    for name in ["r1i", "r2i", "r3i", "r4i"] {
        let token = dtype_token(model.input_fact(input_ix(model, name)?)?);
        if rec.as_ref().is_some_and(|prev| prev != &token) {
            return Err(anyhow("RVM recurrent inputs disagree on float type"));
        }
        rec = Some(token);
    }
    Ok((src, rec.unwrap_or_else(|| "f32".to_string())))
}

fn dtype_token(fact: &InferenceFact) -> String {
    let text = format!("{:?}", fact.datum_type);
    if text.contains("F16") || text.contains("f16") { "f16".to_string() } else { "f32".to_string() }
}

fn datum(token: &str) -> TractResult<DatumType> {
    match token {
        "f16" => Ok(f16::datum_type()),
        "f32" => Ok(f32::datum_type()),
        other => Err(anyhow(&format!("unsupported dtype {other}"))),
    }
}

fn fact_shape(token: &str, shape: &[usize]) -> TractResult<InferenceFact> {
    let dims: TVec<TDim> = shape.iter().map(|d| d.to_dim()).collect();
    Ok(InferenceFact::dt_shape(datum(token)?, dims))
}

fn concretize(model: &TypedModel, w: usize, h: usize) -> TractResult<TypedModel> {
    let symbols = model.symbols.all_symbols();
    if symbols.is_empty() {
        return Ok(model.clone());
    }
    let mut subs = std::collections::HashMap::new();
    for sym in symbols {
        let name = sym.to_string();
        let value: i64 = if name == "H" { h as i64 } else if name == "W" { w as i64 } else { continue };
        subs.insert(sym, value.to_dim());
    }
    if subs.is_empty() {
        return Ok(model.clone());
    }
    model.set_symbols(&subs)
}

/// Replace StridedSlice with the Slice wiring its own declutter uses, and nothing else.
fn lower_strided_slice(model: &mut TypedModel) -> TractResult<()> {
    use tract_core::ops::array::StridedSlice;
    loop {
        let found = model.nodes().iter().find_map(|node| {
            node.op_as::<StridedSlice>().and_then(|op| op.declutter(model, node).ok().flatten())
        });
        let Some(patch) = found else { break };
        patch.apply(model)?;
    }
    Ok(())
}

fn anyhow(msg: &str) -> TractError {
    std::io::Error::other(msg).into()
}

fn fixed(bytes: &[u8], spec: &str) -> TractResult<TypedModel> {
    let mut model = tract_onnx::onnx()
        .with_ignore_value_info(true)
        .with_ignore_output_shapes(true)
        .model_for_read(&mut std::io::Cursor::new(bytes))?;
    for (i, item) in spec.split(';').filter(|s| !s.trim().is_empty()).enumerate() {
        let shape: Vec<usize> = item.split(',').map(|d| d.trim().parse().unwrap_or(1)).collect();
        model.set_input_fact(i, f32::fact(shape).into())?;
    }
    for o in 0..model.outputs.len() {
        model.set_output_fact(o, InferenceFact::default())?;
    }
    let mut typed = model.into_typed()?;
    typed.declutter()?;
    Ok(typed)
}

fn pulse(bytes: &[u8], spec: &str) -> TractResult<TypedModel> {
    let mut model = tract_onnx::onnx()
        .with_ignore_output_shapes(true)
        .model_for_read(&mut std::io::Cursor::new(bytes))?;
    let symbol = model.symbols.sym("S");
    for (i, item) in spec.split(';').filter(|s| !s.trim().is_empty()).enumerate() {
        let dims: TVec<TDim> = item
            .split(',')
            .map(|d| {
                let d = d.trim();
                if d == "S" { symbol.to_dim() } else { d.parse::<usize>().unwrap_or(1).to_dim() }
            })
            .collect();
        model = model.with_input_fact(i, InferenceFact::dt_shape(f32::datum_type(), dims))?;
    }
    model.analyse(true)?;
    let mut typed = model.into_typed()?;
    typed.declutter()?;
    let mut pulsed = tract_pulse::model::PulsedModel::new(&typed, symbol, &1.to_dim())?.into_typed()?;
    pulsed.declutter()?;
    Ok(pulsed)
}

fn concrete_inputs(model: &TypedModel) -> TractResult<Vec<String>> {
    let mut lines = Vec::new();
    for outlet in model.input_outlets()? {
        let fact = model.outlet_fact(*outlet)?;
        let shape = fact.shape.as_concrete().ok_or_else(|| anyhow("input shape is not concrete"))?;
        lines.push(shape.iter().map(|d| d.to_string()).collect::<Vec<_>>().join(","));
    }
    Ok(lines)
}

fn max_abs(onnx_model: &TypedModel, nnef_model: &TypedModel) -> TractResult<f32> {
    let a = onnx_model.clone().into_runnable()?;
    let b = nnef_model.clone().into_runnable()?;
    let mut inputs = TVec::new();
    let mut state = 0x12345678u32;
    for outlet in a.model().input_outlets()? {
        let fact = a.model().outlet_fact(*outlet)?;
        let shape = fact.shape.as_concrete().ok_or_else(|| anyhow("onnx input is not concrete"))?;
        let n = shape.iter().product::<usize>();
        let mut v = vec![0f32; n];
        for x in &mut v {
            state = state.wrapping_mul(1103515245).wrapping_add(12345);
            *x = (state as f32 / u32::MAX as f32) - 0.5;
        }
        let made = Tensor::from_shape(shape, &v)?;
        let cast = made.cast_to_dt(fact.datum_type)?.into_owned();
        inputs.push(cast.into());
    }
    let ya = a.run(inputs.clone())?;
    let yb = b.run(inputs)?;
    let mut max = 0f32;
    for (oa, ob) in ya.iter().zip(yb.iter()) {
        let fa = f32s(oa)?;
        let fb = f32s(ob)?;
        for (u, v) in fa.iter().zip(fb.iter()) {
            max = max.max((u - v).abs());
        }
    }
    Ok(max)
}

fn f32s(value: &TValue) -> TractResult<Vec<f32>> {
    if let Ok(view) = value.to_plain_array_view::<f32>() {
        return Ok(view.iter().copied().collect());
    }
    let tensor = value.clone().into_tensor();
    let cast = tensor.cast_to::<f32>()?.into_owned();
    Ok(cast.to_plain_array_view::<f32>()?.iter().copied().collect())
}
