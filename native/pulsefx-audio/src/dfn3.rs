//! Pure-Rust streaming DeepFilterNet3 (48 kHz, N = 960, H = 480) engine.
//!
//! Faithful port of `web/sdk/pulsefx-audio/dfn3.mjs` + `dsp.mjs`.
//! Runs the three official pulsed Tract NNEF graphs (`dfn3_enc`, `dfn3_erb_dec`,
//! `dfn3_df_dec`) and synthesizes via Tract's streaming `PulsedIstft` op.

use std::collections::VecDeque;
use std::f32::consts::PI;
use std::sync::Arc;
use std::time::Instant;

use anyhow::{Result, bail};
use pulsefx_core::{Dfn3Config, Dfn3Params, Dfn3Stage};
use pulsefx_tract::PulseModel;
use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};
use tract_core::ops::fft::{IstftNorm, IstftWindow};

const MEAN_NORM_INIT: [f32; 2] = [-60.0, -90.0];
const UNIT_NORM_INIT: [f32; 2] = [0.001, 0.0001];

pub fn freq2erb(hz: f32) -> f32 {
    9.265 * (hz / (24.7 * 9.265)).ln_1p()
}

pub fn erb2freq(e: f32) -> f32 {
    (24.7 * 9.265) * ((e / 9.265).exp() - 1.0)
}

/// Number of FFT bins per ERB band (matches `libDF` `erb_fb`).
pub fn erb_fb(sr: u32, fft_size: usize, nb_bands: usize, min_nb_freqs: usize) -> Vec<usize> {
    let nyq = sr as f32 / 2.0;
    let fw = sr as f32 / fft_size as f32;
    let lo = freq2erb(0.0);
    let hi = freq2erb(nyq);
    let mut erb = vec![0usize; nb_bands];
    let step = (hi - lo) / nb_bands as f32;
    let mut prev: isize = 0;
    let mut over: isize = 0;
    for (i, slot) in erb.iter_mut().enumerate() {
        let fr = erb2freq(lo + (i as f32 + 1.0) * step);
        let fb = (fr / fw).round() as isize;
        let mut nb = fb - prev - over;
        if nb < min_nb_freqs as isize {
            over = min_nb_freqs as isize - nb;
            nb = min_nb_freqs as isize;
        } else {
            over = 0;
        }
        *slot = nb.max(0) as usize;
        prev = fb;
    }
    if let Some(last) = erb.last_mut() {
        *last += 1;
    }
    let total: usize = erb.iter().sum();
    let expected = fft_size / 2 + 1;
    if total > expected
        && let Some(last) = erb.last_mut()
    {
        *last = last.saturating_sub(total - expected);
    }
    erb
}

fn calc_norm_alpha(sr: u32, hop: usize, tau: f32) -> f32 {
    let alpha = (-((hop as f64 / sr as f64) / tau as f64)).exp();
    let mut a = 1.0f64;
    let mut p = 3i32;
    while a >= 1.0 {
        let scale = 10f64.powi(p);
        a = (alpha * scale).round() / scale;
        p += 1;
    }
    a as f32
}

fn noisy_frame_idx(df_order: usize, lookahead: usize) -> usize {
    df_order.saturating_sub(lookahead).saturating_sub(1)
}


/// Vorbis power-complementary analysis window.
pub fn vorbis_window(n: usize) -> Vec<f32> {
    (0..n)
        .map(|i| {
            let s = (PI * (i as f32 + 0.5) / n as f32).sin();
            (0.5 * PI * s * s).sin()
        })
        .collect()
}

/// `libDF` post-filter applied in place on interleaved complex spectrum `enh`.
pub fn post_filter(noisy: &[f32], enh: &mut [f32], beta: f32, nb: usize) {
    let bp1 = beta + 1.0;
    let eps = 1e-12f32;
    let hp = PI / 2.0;
    let limit = nb - (nb % 4);
    for k in 0..limit {
        let en = enh[2 * k].hypot(enh[2 * k + 1]);
        let nn = noisy[2 * k].hypot(noisy[2 * k + 1]);
        let g = (en / (nn + eps)).clamp(eps, 1.0);
        let gs = g * (g * hp).sin();
        let r = g / gs;
        let pf = (bp1 * g / (1.0 + beta * r * r)) / g;
        enh[2 * k] *= pf;
        enh[2 * k + 1] *= pf;
    }
}

pub struct Dfn3Engine {
    cfg: Dfn3Config,
    n: usize,
    h: usize,
    f: usize,
    lookahead: usize,
    alpha: f32,
    erb: Vec<usize>,
    win: Vec<f32>,
    wnorm: f32,
    fft: Arc<dyn Fft<f32>>,
    fft_buf: Vec<Complex<f32>>,
    fft_scratch: Vec<Complex<f32>>,
    tmp: Vec<f32>,
    out: Vec<f32>,
    enc: PulseModel,
    erb_dec: PulseModel,
    df_dec: PulseModel,
    ola: PulseModel,
    ybuf: VecDeque<Vec<f32>>,
    xbuf: VecDeque<Vec<f32>>,
    mean_norm: Vec<f32>,
    unit_norm: Vec<f32>,
    amem: Vec<f32>,
    in_ring: Vec<f32>,
    erb_buf: Vec<f32>,
    spec_out: Vec<f32>,
    skipped: bool,
    skip: u32,
    params: Dfn3Params,
    atten_lim: Option<f32>,
    pub last_ms: f32,
    pub last_lsnr_db: Option<f32>,
    pub last_stage: Dfn3Stage,
    pub stage_zero: u64,
    pub stage_none: u64,
    pub stage_erb: u64,
    pub stage_erbdf: u64,
    pub stage_silent: u64,
}

impl Dfn3Engine {
    /// Load DeepFilterNet3 from `[enc, erb_dec, df_dec]` gzip NNEF archives.
    pub fn load(
        cfg: Dfn3Config,
        params: Dfn3Params,
        enc_bytes: &[u8],
        erb_dec_bytes: &[u8],
        df_dec_bytes: &[u8],
    ) -> Result<Self> {
        let n = cfg.fft_size;
        let h = cfg.hop_size;
        if n == 0 || h == 0 || !n.is_multiple_of(2) || h > n {
            bail!("invalid DFN3 fft/hop sizes: n={n}, h={h}");
        }
        let f = n / 2 + 1;
        let lookahead = cfg.conv_lookahead.max(cfg.df_lookahead);
        let alpha = calc_norm_alpha(cfg.sr, h, cfg.norm_tau);
        let erb = erb_fb(cfg.sr, n, cfg.nb_erb, cfg.min_nb_erb_freqs);
        let win = vorbis_window(n);
        let wnorm = 1.0 / ((n * n) as f32 / (2.0 * h as f32));

        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(n);
        let scratch_len = fft.get_inplace_scratch_len();

        let enc = PulseModel::from_pulsed_nnef_bytes(enc_bytes)?;
        let erb_dec = PulseModel::from_pulsed_nnef_bytes(erb_dec_bytes)?;
        let df_dec = PulseModel::from_pulsed_nnef_bytes(df_dec_bytes)?;
        let ola = PulseModel::build_istft(n, h, IstftWindow::Vorbis, IstftNorm::ScaleN)?;

        let ylen = cfg.df_order + cfg.conv_lookahead;
        let xlen = cfg.df_order.max(lookahead);
        let ybuf = (0..ylen).map(|_| vec![0.0f32; 2 * f]).collect();
        let xbuf = (0..xlen).map(|_| vec![0.0f32; 2 * f]).collect();

        let mut engine = Self {
            cfg,
            n,
            h,
            f,
            lookahead,
            alpha,
            erb,
            win,
            wnorm,
            fft,
            fft_buf: vec![Complex::new(0.0, 0.0); n],
            fft_scratch: vec![Complex::new(0.0, 0.0); scratch_len],
            tmp: vec![0.0; n],
            out: vec![0.0; h],
            enc,
            erb_dec,
            df_dec,
            ola,
            ybuf,
            xbuf,
            mean_norm: vec![0.0; cfg.nb_erb],
            unit_norm: vec![0.0; cfg.nb_df],
            amem: vec![0.0; n - h],
            in_ring: vec![0.0; n],
            erb_buf: vec![0.0; cfg.nb_erb],
            spec_out: vec![0.0; 2 * f],
            skipped: false,
            skip: 0,
            params,
            atten_lim: None,
            last_ms: 0.0,
            last_lsnr_db: None,
            last_stage: Dfn3Stage::None,
            stage_zero: 0,
            stage_none: 0,
            stage_erb: 0,
            stage_erbdf: 0,
            stage_silent: 0,
        };
        engine.set_params(params);
        engine.reset()?;
        Ok(engine)
    }

    pub fn sample_rate(&self) -> u32 {
        self.cfg.sr
    }

    pub fn hop_size(&self) -> usize {
        self.h
    }

    pub fn params(&self) -> Dfn3Params {
        self.params
    }

    pub fn set_params(&mut self, mut p: Dfn3Params) {
        if p.post_filter_beta < 0.0 {
            p.post_filter_beta = 0.0;
        }
        let lim = p.atten_lim_db.abs();
        self.atten_lim = if lim >= 100.0 {
            None
        } else if lim < 0.01 {
            Some(1.0)
        } else {
            Some(10.0f32.powf(-lim / 20.0))
        };
        self.params = p;
    }

    pub fn reset(&mut self) -> Result<()> {
        for v in &mut self.ybuf {
            v.fill(0.0);
        }
        for v in &mut self.xbuf {
            v.fill(0.0);
        }
        let nb_erb = self.cfg.nb_erb;
        let denom = (nb_erb.saturating_sub(1)).max(1) as f32;
        for (i, slot) in self.mean_norm.iter_mut().enumerate() {
            *slot = MEAN_NORM_INIT[0] + (i as f32) * (MEAN_NORM_INIT[1] - MEAN_NORM_INIT[0]) / denom;
        }
        let nb_df = self.cfg.nb_df;
        let denom_df = (nb_df.saturating_sub(1)).max(1) as f32;
        for (i, slot) in self.unit_norm.iter_mut().enumerate() {
            *slot =
                UNIT_NORM_INIT[0] + (i as f32) * (UNIT_NORM_INIT[1] - UNIT_NORM_INIT[0]) / denom_df;
        }
        self.amem.fill(0.0);
        self.in_ring.fill(0.0);
        self.skipped = false;
        self.skip = 0;
        self.enc.reset()?;
        self.erb_dec.reset()?;
        self.df_dec.reset()?;
        self.ola.reset()?;
        Ok(())
    }

    fn stages(&self, lsnr: f32) -> (bool, bool, bool) {
        let p = &self.params;
        if lsnr < p.min_db_thresh {
            (false, true, false)
        } else if lsnr > p.max_db_erb_thresh {
            (false, false, false)
        } else if lsnr > p.max_db_df_thresh {
            (true, false, false)
        } else {
            (true, false, true)
        }
    }

    /// Process exactly one hop of `H = 480` new mono 48 kHz samples in `[-1.0, 1.0]`
    /// and write the `H = 480` enhanced output samples into `output`.
    pub fn process_hop(&mut self, hop_in: &[f32], output: &mut [f32]) -> Result<()> {
        debug_assert_eq!(hop_in.len(), self.h);
        debug_assert_eq!(output.len(), self.h);

        let keep = self.n - self.h;
        self.in_ring.copy_within(self.h..self.n, 0);
        self.in_ring[keep..self.n].copy_from_slice(hop_in);

        let mut e = 0.0f32;
        for &s in hop_in {
            e += s * s;
        }
        let quiet = (e / self.h as f32) < 1e-7f32;
        let sk = self.params.silence_skip_frames;
        if quiet {
            self.skip = self.skip.saturating_add(1);
        } else {
            self.skip = 0;
        }
        if if sk == 0 { quiet } else { self.skip > sk } {
            output.fill(0.0);
            self.skipped = true;
            self.last_lsnr_db = Some(-15.0);
            self.last_stage = Dfn3Stage::Silent;
            self.stage_silent += 1;
            self.last_ms = 0.0;
            return Ok(());
        }

        if self.skipped {
            for i in 0..keep {
                self.tmp[i] = self.amem[i] * self.win[i];
            }
            for i in keep..self.n {
                self.tmp[i] = self.in_ring[i] * self.win[i];
            }
        } else {
            for i in 0..self.n {
                self.tmp[i] = self.in_ring[i] * self.win[i];
            }
        }
        self.amem.copy_from_slice(&self.in_ring[self.h..self.n]);
        self.skipped = false;

        // Rotate rolling spectral buffers without heap allocation.
        let mut y = self.ybuf.pop_front().expect("ybuf non-empty");
        let mut x = self.xbuf.pop_front().expect("xbuf non-empty");

        for (slot, &v) in self.fft_buf.iter_mut().zip(self.tmp.iter()) {
            *slot = Complex::new(v, 0.0);
        }
        self.fft.process_with_scratch(&mut self.fft_buf, &mut self.fft_scratch);
        for k in 0..self.f {
            let c = self.fft_buf[k];
            y[2 * k] = c.re * self.wnorm;
            y[2 * k + 1] = c.im * self.wnorm;
        }
        x.copy_from_slice(&y);

        // Extract ERB and complex features from `y`.
        let mut off = 0usize;
        for b in 0..self.cfg.nb_erb {
            let count = self.erb[b];
            let mut sum = 0.0f32;
            for j in 0..count {
                let k = off + j;
                let re = y[2 * k];
                let im = y[2 * k + 1];
                sum += re * re + im * im;
            }
            off += count;
            let v = 10.0 * (sum / count.max(1) as f32 + 1e-10).log10();
            self.mean_norm[b] = v * (1.0 - self.alpha) + self.mean_norm[b] * self.alpha;
            self.erb_buf[b] = (v - self.mean_norm[b]) / 40.0;
        }

        let nb_df = self.cfg.nb_df;
        {
            self.enc.set_input_slice(0, &self.erb_buf);
            let alpha = self.alpha;
            let unit_norm = &mut self.unit_norm;
            self.enc.with_input_mut(1, |enc_in1| {
                for k in 0..nb_df {
                    let re = y[2 * k];
                    let im = y[2 * k + 1];
                    unit_norm[k] = re.hypot(im) * (1.0 - alpha) + unit_norm[k] * alpha;
                    let d = unit_norm[k].sqrt().max(1e-12);
                    enc_in1[k] = re / d;
                    enc_in1[nb_df + k] = im / d;
                }
            });
        }

        self.ybuf.push_back(y);
        self.xbuf.push_back(x);

        let noisy_idx = noisy_frame_idx(self.cfg.df_order, self.lookahead);
        let t0 = Instant::now();

        if self.atten_lim == Some(1.0) {
            self.last_ms = 0.0;
            self.last_lsnr_db = Some(35.0);
            self.last_stage = Dfn3Stage::None;
            self.ola.set_input_slice(0, &self.xbuf[noisy_idx]);
            self.ola.run()?;
            output.copy_from_slice(&self.ola.output_slice(0)[..self.h]);
            self.stage_none += 1;
            return Ok(());
        }

        self.enc.run()?;
        let lsnr = self.enc.output_slice(6)[0];
        let (apply_gains, apply_zeros, apply_df) = self.stages(lsnr);

        let target_idx = self.cfg.df_order - 1;
        if apply_gains {
            self.erb_dec.set_input_slice(0, self.enc.output_slice(4));
            self.erb_dec.set_input_slice(1, self.enc.output_slice(3));
            self.erb_dec.set_input_slice(2, self.enc.output_slice(2));
            self.erb_dec.set_input_slice(3, self.enc.output_slice(1));
            self.erb_dec.set_input_slice(4, self.enc.output_slice(0));
            self.erb_dec.run()?;
            let m = self.erb_dec.output_slice(0);
            let target = &mut self.ybuf[target_idx];
            let mut o = 0usize;
            for (&g, &bins) in m.iter().zip(self.erb.iter()).take(self.cfg.nb_erb) {
                for _ in 0..bins {
                    target[2 * o] *= g;
                    target[2 * o + 1] *= g;
                    o += 1;
                }
            }
            self.skip = 0;
        } else if apply_zeros {
            self.ybuf[target_idx].fill(0.0);
            self.skip = 0;
        } else {
            self.skip = self.skip.saturating_add(1);
        }

        self.spec_out.copy_from_slice(&self.ybuf[target_idx]);

        if apply_df {
            self.df_dec.set_input_slice(0, self.enc.output_slice(4));
            self.df_dec.set_input_slice(1, self.enc.output_slice(5));
            self.df_dec.run()?;
            let cf = self.df_dec.output_slice(0);
            for k in 0..nb_df {
                self.spec_out[2 * k] = 0.0;
                self.spec_out[2 * k + 1] = 0.0;
            }
            let df_order = self.cfg.df_order;
            for t in 0..df_order {
                let s = &self.xbuf[t];
                for k in 0..nb_df {
                    let ci = (k * df_order + t) * 2;
                    let cr = cf[ci];
                    let cim = cf[ci + 1];
                    let sr = s[2 * k];
                    let si = s[2 * k + 1];
                    self.spec_out[2 * k] += sr * cr - si * cim;
                    self.spec_out[2 * k + 1] += sr * cim + si * cr;
                }
            }
        }

        self.last_ms = t0.elapsed().as_secs_f32() * 1000.0;
        let noisy = &self.xbuf[noisy_idx];
        if apply_gains && self.params.post_filter_beta > 0.0 {
            post_filter(noisy, &mut self.spec_out, self.params.post_filter_beta, self.f);
        }
        if let Some(l) = self.atten_lim {
            for (dst, &nz) in self.spec_out.iter_mut().zip(noisy.iter()) {
                *dst = *dst * (1.0 - l) + l * nz;
            }
        }

        self.last_lsnr_db = Some(lsnr);
        let stage = if apply_zeros {
            self.stage_zero += 1;
            Dfn3Stage::Zero
        } else if !apply_gains {
            self.stage_none += 1;
            Dfn3Stage::None
        } else if apply_df {
            self.stage_erbdf += 1;
            Dfn3Stage::ErbDf
        } else {
            self.stage_erb += 1;
            Dfn3Stage::Erb
        };
        self.last_stage = stage;

        self.ola.set_input_slice(0, &self.spec_out);
        self.ola.run()?;
        let ola_out = self.ola.output_slice(0);
        output.copy_from_slice(&ola_out[..self.h]);
        self.out.copy_from_slice(output);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::noisy_frame_idx;

    #[test]
    fn noisy_frame_idx_saturates_when_lookahead_reaches_df_order() {
        assert_eq!(noisy_frame_idx(4, 4), 0);
        assert_eq!(noisy_frame_idx(3, 4), 0);
        assert_eq!(noisy_frame_idx(5, 4), 0);
        assert_eq!(noisy_frame_idx(6, 4), 1);
    }
}
