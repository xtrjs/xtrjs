// Handwritten, idiomatic Rust, with the same operations in the same order as examples/ema.ts and rsi.ts
// (so the results are bit-for-bit identical). It serves as a ceiling to measure the generated code against.

pub fn ema(values: &[f64], period: i32) -> Vec<f64> {
    let Some(&first) = values.first() else {
        return Vec::new();
    };
    let k = 2.0 / (period as f64 + 1.0);
    let mut out = Vec::with_capacity(values.len());
    out.push(first);
    let mut prev = first;
    for &x in &values[1..] {
        prev = x * k + prev * (1.0 - k);
        out.push(prev);
    }
    out
}

fn rsi_value(gain: f64, loss: f64) -> f64 {
    if loss == 0.0 {
        100.0
    } else {
        100.0 - 100.0 / (1.0 + gain / loss)
    }
}

pub fn rsi(values: &[f64], period: i32) -> Vec<f64> {
    let n = values.len();
    let mut out = vec![f64::NAN; n];
    if period <= 0 || n as i64 <= period as i64 {
        return out;
    }
    let p = period as usize;
    let pf = period as f64;
    let pm1 = (period - 1) as f64;

    let (mut gain, mut loss) = (0.0f64, 0.0f64);
    for i in 1..=p {
        let d = values[i] - values[i - 1];
        if d > 0.0 {
            gain += d;
        } else {
            loss -= d;
        }
    }
    gain /= pf;
    loss /= pf;
    out[p] = rsi_value(gain, loss);

    for i in p + 1..n {
        let d = values[i] - values[i - 1];
        let (g, l) = if d > 0.0 { (d, 0.0) } else { (0.0, -d) };
        gain = (gain * pm1 + g) / pf;
        loss = (loss * pm1 + l) / pf;
        out[i] = rsi_value(gain, loss);
    }
    out
}
