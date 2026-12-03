//! ONNX -> decluttered, optimised Tract NNEF (.nnef.tgz).
//! nnef-export <in.onnx> <out.nnef.tgz> [shape-spec]
//! A shape-spec that contains S is pulsed (symbol S, pulse length 1).
//! Prints the concrete input shapes, then MAX_ABS <diff> against the ONNX plan.
use std::io::Write;
use tract_onnx::prelude::*;
use tract_pulse::model::PulsedModelExt;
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
    let decluttered = rvm_graph(bytes, ratio, hw)?;
    let nnef = tract_nnef::nnef().with_pulse();
    let optimized_try = decluttered.clone().into_optimized();
    let (stage, to_dump) = match optimized_try {
        Ok(optimized) => match write_vec(&nnef, &optimized) {
            Ok(_) => ("optimized", optimized),
            Err(err) => {
                println!("OPTIMIZED_NOT_SERIALIZABLE {err}");
                ("decluttered", decluttered.clone())
            }
        },
        Err(err) => {
            println!("OPTIMIZE_FAILED {err}");
            ("decluttered", decluttered.clone())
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
        let diff = max_abs(&onnx, &nnef_model)?;
        println!("MAX_ABS {w}x{h} {diff}");
    }
    Ok(())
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
    let (src_dt, rec_dt) = input_dtypes(&model)?;
    if let Some((w, h)) = hw {
        let down_w = (w as f32 * ratio).round() as usize;
        let down_h = (h as f32 * ratio).round() as usize;
        if down_w == 0 || down_h == 0 {
            return Err(anyhow("RVM ratio collapses the frame"));
        }
        let spec = [(16usize, 2usize), (20, 4), (40, 8), (64, 16)];
        let src_ix = input_ix(&model, "src")?;
        model.set_input_fact(src_ix, fact_shape(&src_dt, &[1, 3, h, w])?)?;
        for (i, (channels, stride)) in spec.iter().enumerate() {
            let ix = input_ix(&model, names[i + 1])?;
            let shape = [1, *channels, down_h.div_ceil(*stride), down_w.div_ceil(*stride)];
            model.set_input_fact(ix, fact_shape(&rec_dt, &shape)?)?;
        }
    } else {
        let hsym = model.symbols.sym("H");
        let wsym = model.symbols.sym("W");
        let src_ix = input_ix(&model, "src")?;
        model.set_input_fact(
            src_ix,
            InferenceFact::dt_shape(datum(&src_dt)?, tvec![1.to_dim(), 3.to_dim(), hsym.to_dim(), wsym.to_dim()]),
        )?;
    }
    for o in 0..model.outputs.len() {
        model.set_output_fact(o, InferenceFact::default())?;
    }
    model.analyse(true)?;
    let mut typed = model.into_typed()?;
    typed.declutter()?;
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
