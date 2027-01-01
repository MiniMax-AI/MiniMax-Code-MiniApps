use soundcraft_dsp::Plugin;
use soundcraft_dsp::meter::LoudnessMeter;
use soundcraft_dsp::plugins::dynamics::{Compressor, Maximizer};
use soundcraft_dsp::plugins::reverb::Reverb;
use std::cell::RefCell;

const BLOCK: usize = 128;

enum Engine {
    Effect {
        fx: Box<dyn Plugin>,
        kind: u32,
        last: Option<[f32; 4]>,
    },
    Meter(Box<LoudnessMeter>),
}

struct Processor {
    engine: Engine,
    io: [Vec<f32>; 2],
}

// Keep the ABI free of raw Rust object pointers. Moving a Vec leaves its samples in place.
thread_local! {
    static SLOTS: RefCell<Vec<Option<Processor>>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub fn create(sample_rate: f32, kind: u32) -> usize {
    let engine = if kind == 3 {
        Engine::Meter(Box::new(LoudnessMeter::new(sample_rate, 2)))
    } else {
        let mut fx: Box<dyn Plugin> = match kind {
            0 => Box::new(Compressor::new()),
            1 => Box::new(Reverb::room()),
            2 => Box::new(Maximizer::new()),
            _ => return 0,
        };
        fx.prepare(sample_rate, BLOCK, 2);
        Engine::Effect {
            fx,
            kind,
            last: None,
        }
    };
    let processor = Processor {
        engine,
        io: [vec![0.0; BLOCK], vec![0.0; BLOCK]],
    };
    SLOTS.with_borrow_mut(|slots| {
        if let Some(i) = slots.iter().position(Option::is_none) {
            slots[i] = Some(processor);
            i + 1
        } else {
            slots.push(Some(processor));
            slots.len()
        }
    })
}

fn channel(handle: usize, index: usize) -> usize {
    SLOTS.with_borrow_mut(|slots| {
        slots
            .get_mut(handle.wrapping_sub(1))
            .and_then(Option::as_mut)
            .map_or(0, |p| p.io[index].as_mut_ptr() as usize)
    })
}

#[unsafe(no_mangle)]
pub fn left(handle: usize) -> usize {
    channel(handle, 0)
}

#[unsafe(no_mangle)]
pub fn right(handle: usize) -> usize {
    channel(handle, 1)
}

#[unsafe(no_mangle)]
pub fn process(handle: usize, frames: usize, a: f32, b: f32, c: f32, d: f32) {
    if !(1..=BLOCK).contains(&frames) {
        return;
    }
    SLOTS.with_borrow_mut(|slots| {
        let Some(Some(p)) = slots.get_mut(handle.wrapping_sub(1)) else {
            return;
        };
        let (fx, kind, last) = match &mut p.engine {
            Engine::Meter(meter) => return meter.process(&p.io, frames),
            Engine::Effect { fx, kind, last } => (fx, *kind, last),
        };
        let params = [a, b, c, d];
        if *last != Some(params) {
            match kind {
                0 => {
                    fx.set_param("threshold", a.clamp(-60.0, 0.0));
                    fx.set_param("ratio", b.clamp(1.0, 20.0));
                    fx.set_param("attack", c.clamp(1.0, 100.0));
                    fx.set_param("release", d.clamp(10.0, 1000.0));
                }
                1 => {
                    fx.set_param("mix", 100.0 * a.clamp(0.0, 1.0));
                    fx.set_param("size", 100.0 * b.clamp(0.0, 1.0));
                    fx.set_param("damping", 20000.0 * 20.0_f32.powf(-c.clamp(0.0, 1.0)));
                }
                _ => {
                    fx.set_param("ceiling", a.clamp(-12.0, 0.0));
                    fx.set_param("release", b.clamp(10.0, 1000.0));
                }
            }
            // Start at the requested mix/size, then preserve smoothing and tails across edits.
            if last.is_none() {
                fx.reset();
            }
            *last = Some(params);
        }
        fx.process(&mut p.io, frames);
    });
}

fn with_meter<T>(handle: usize, f: impl FnOnce(&mut LoudnessMeter) -> T) -> Option<T> {
    SLOTS.with_borrow_mut(|slots| {
        let processor = slots.get_mut(handle.wrapping_sub(1))?.as_mut()?;
        match &mut processor.engine {
            Engine::Meter(meter) => Some(f(meter)),
            _ => None,
        }
    })
}

#[unsafe(no_mangle)]
pub fn integrated(handle: usize) -> f32 {
    with_meter(handle, |m| m.integrated_lufs()).unwrap_or(f32::NAN)
}

#[unsafe(no_mangle)]
pub fn momentary(handle: usize) -> f32 {
    with_meter(handle, |m| m.momentary_lufs()).unwrap_or(f32::NAN)
}

#[unsafe(no_mangle)]
pub fn short_term(handle: usize) -> f32 {
    with_meter(handle, |m| m.short_term_lufs()).unwrap_or(f32::NAN)
}

#[unsafe(no_mangle)]
pub fn true_peak(handle: usize) -> f32 {
    with_meter(handle, |m| m.true_peak_db()).unwrap_or(f32::NAN)
}

#[unsafe(no_mangle)]
pub fn reset_meter(handle: usize) {
    with_meter(handle, LoudnessMeter::reset);
}

#[unsafe(no_mangle)]
pub fn destroy(handle: usize) {
    SLOTS.with_borrow_mut(|slots| {
        if let Some(slot) = slots.get_mut(handle.wrapping_sub(1)) {
            *slot = None;
        }
    });
}
