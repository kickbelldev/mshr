//! 색. 바탕은 무채색이고, 색은 작업 상태에만 쓴다. 주황은 사용자가 답할 것에만 쓴다.

use gpui::{Rgba, WindowAppearance, rgb};

use crate::scene::Tone;

#[derive(Clone, Copy)]
pub struct Theme {
    pub bg: Rgba,
    pub side: Rgba,
    pub panel: Rgba,
    pub sunken: Rgba,
    pub ink: Rgba,
    pub muted: Rgba,
    pub faint: Rgba,
    pub line: Rgba,
    pub line_strong: Rgba,
    pub edge: Rgba,
    ok: Rgba,
    pub fail: Rgba,
    pub work: Rgba,
    you: Rgba,
    you_text: Rgba,
}

/// a를 t만큼, 나머지는 b. CSS의 color-mix(in srgb, a t, b)와 같다.
pub fn mix(a: Rgba, t: f32, b: Rgba) -> Rgba {
    let at = |a: f32, b: f32| a * t + b * (1. - t);
    Rgba { r: at(a.r, b.r), g: at(a.g, b.g), b: at(a.b, b.b), a: at(a.a, b.a) }
}

pub const SANS: &str = if cfg!(target_os = "macos") { ".SystemUIFont" } else { "Inter" };
pub const MONO: &str = if cfg!(target_os = "macos") { "Menlo" } else { "DejaVu Sans Mono" };

impl Theme {
    pub fn of(appearance: WindowAppearance) -> Self {
        match appearance {
            WindowAppearance::Dark | WindowAppearance::VibrantDark => Self {
                bg: rgb(0x101113),
                side: rgb(0x0b0c0e),
                panel: rgb(0x17181b),
                sunken: rgb(0x212227),
                ink: rgb(0xf0f0f2),
                muted: rgb(0xadb0b8),
                faint: rgb(0x92959e),
                line: rgb(0x292a2f),
                line_strong: rgb(0x3d3e46),
                edge: rgb(0x5b5d66),
                ok: rgb(0x5cc48d),
                fail: rgb(0xff7a80),
                work: rgb(0x7fb0ff),
                you: rgb(0xff7a3d),
                you_text: rgb(0xff9565),
            },
            _ => Self {
                bg: rgb(0xf7f7f8),
                side: rgb(0xf1f1f3),
                panel: rgb(0xffffff),
                sunken: rgb(0xf0f0f2),
                ink: rgb(0x17181c),
                muted: rgb(0x565962),
                faint: rgb(0x6a6d75),
                line: rgb(0xe6e6ea),
                line_strong: rgb(0xcfcfd6),
                edge: rgb(0xa9abb3),
                ok: rgb(0x1f7a4d),
                fail: rgb(0xc8283c),
                work: rgb(0x2461c4),
                you: rgb(0xe4520f),
                you_text: rgb(0xb83c0b),
            },
        }
    }

    /// 선, 막대, 상태 그림의 색.
    pub fn tone(&self, tone: Tone) -> Rgba {
        match tone {
            Tone::Done => self.ok,
            Tone::Failed => self.fail,
            Tone::Blocked => mix(self.fail, 0.45, self.edge),
            Tone::Working => self.work,
            Tone::User => self.you,
            Tone::Queued | Tone::Lead | Tone::Member => mix(self.work, 0.4, self.edge),
            Tone::Pending | Tone::Removed => self.faint,
        }
    }

    /// 작은 글로 적는 상태의 색. 눈에 띄어야 하는 것만 색을 입힌다.
    pub fn tone_text(&self, tone: Tone) -> Rgba {
        match tone {
            Tone::User => self.you_text,
            Tone::Failed | Tone::Working => self.tone(tone),
            _ => self.muted,
        }
    }
}

/// 바탕까지 칠해 눈에 띄게 할 상태.
pub fn loud(tone: Tone) -> bool {
    matches!(tone, Tone::Working | Tone::Failed | Tone::User)
}
