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
        inputs.push(Tensor::from_shape(shape, &v)?.into());
    }
    let ya = a.run(inputs.clone())?;
    let yb = b.run(inputs)?;
    let mut max = 0f32;
    for (oa, ob) in ya.iter().zip(yb.iter()) {
        let fa = oa.to_plain_array_view::<f32>()?;
        let fb = ob.to_plain_array_view::<f32>()?;
        for (u, v) in fa.iter().zip(fb.iter()) {
            max = max.max((u - v).abs());
        }
    }
    Ok(max)
}
