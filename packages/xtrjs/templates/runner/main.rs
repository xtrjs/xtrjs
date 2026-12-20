use std::io::{self, BufRead, Write};
use std::time::Instant;
use xtr_out::*;

fn parse_bits(line: &str) -> Vec<f64> {
    line.split_whitespace()
        .map(|h| f64::from_bits(u64::from_str_radix(h, 16).unwrap()))
        .collect()
}

fn main() {
    let stdin = io::stdin();
    let mut lines = stdin.lock().lines();
    let head = lines.next().unwrap().unwrap();
    let mut it = head.split_whitespace();
    let name = it.next().unwrap().to_string();
    let period: i32 = it.next().unwrap().parse().unwrap();
    let values = parse_bits(&lines.next().unwrap_or(Ok(String::new())).unwrap());

    let t = Instant::now();
    let out: Vec<f64> = match name.as_str() {
        // DISPATCH
        _ => {
            eprintln!("unknown function: {}", name);
            std::process::exit(2);
        }
    };
    eprintln!("ns {}", t.elapsed().as_nanos());

    let stdout = io::stdout();
    let mut w = io::BufWriter::new(stdout.lock());
    for v in out {
        writeln!(w, "{:016x}", v.to_bits()).unwrap();
    }
}
