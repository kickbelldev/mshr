//! 색. 바탕은 무채색이고, 색은 작업 상태에만 쓴다. 주황은 사용자가 답할 것에만 쓴다.
//! 바뀐 코드를 볼 때만 따로 색을 쓴다: 바뀐 곳은 파랑, 더한 곳은 초록, 뺀 곳은 회색이고, 코드에도 색을 입힌다.

use gpui::{Rgba, WindowAppearance, rgb};

use crate::scene::{PartKind, Token, Tone};

#[derive(Clone, Copy)]
pub struct Theme {
    pub bg: Rgba,
    pub side: Rgba,
    pub panel: Rgba,
    pub sunken: Rgba,
    /// 여럿 가운데 고른 것. 어두울 때도 둘레보다 밝다.
    pub raised: Rgba,
    pub ink: Rgba,
    pub muted: Rgba,
    pub faint: Rgba,
    pub line: Rgba,
    pub line_strong: Rgba,
    pub edge: Rgba,
    /// 지도에서 태스크를 잇는 선
    pub wire: Rgba,
    /// 색이 옅게 깔린 바탕은 어두울 때 더 짙어야 보인다.
    pub dark: bool,
    ok: Rgba,
    pub fail: Rgba,
    pub work: Rgba,
    you: Rgba,
    you_text: Rgba,
    string: Rgba,
    number: Rgba,
    name: Rgba,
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
                raised: rgb(0x303138),
                ink: rgb(0xf0f0f2),
                muted: rgb(0xadb0b8),
                faint: rgb(0x92959e),
                line: rgb(0x292a2f),
                line_strong: rgb(0x3d3e46),
                edge: rgb(0x5b5d66),
                wire: rgb(0x44464e),
                dark: true,
                ok: rgb(0x5cc48d),
                fail: rgb(0xff7a80),
                work: rgb(0x7fb0ff),
                you: rgb(0xff7a3d),
                you_text: rgb(0xff9565),
                string: rgb(0x86c98f),
                number: rgb(0x5fc3cf),
                name: rgb(0x9fd0e6),
            },
            _ => Self {
                bg: rgb(0xf7f7f8),
                side: rgb(0xf1f1f3),
                panel: rgb(0xffffff),
                sunken: rgb(0xf0f0f2),
                raised: rgb(0xffffff),
                ink: rgb(0x17181c),
                muted: rgb(0x565962),
                faint: rgb(0x6a6d75),
                line: rgb(0xe6e6ea),
                line_strong: rgb(0xcfcfd6),
                edge: rgb(0xa9abb3),
                wire: rgb(0xc2c4cc),
                dark: false,
                ok: rgb(0x1f7a4d),
                fail: rgb(0xc8283c),
                work: rgb(0x2461c4),
                you: rgb(0xe4520f),
                you_text: rgb(0xb83c0b),
                string: rgb(0x0f7031),
                number: rgb(0x0b6fa8),
                name: rgb(0x00627a),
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

    /// 바탕(base)에 옅게 깔아 고른 것이나 아직 차례가 아닌 것을 나타낸다. t는 밝을 때의 짙기.
    pub fn tint(&self, t: f32, base: Rgba) -> Rgba {
        mix(self.ink, if self.dark { t * 1.4 } else { t }, base)
    }

    /// 상태의 색을 띤 카드의 테두리. 꽉 찬 색은 상태 그림에만 쓴다.
    pub fn rim(&self, tone: Tone) -> Rgba {
        mix(self.tone(tone), if self.dark { 0.42 } else { 0.34 }, self.panel)
    }

    /// 고른 글의 바탕.
    pub fn picked(&self) -> Rgba {
        Rgba { a: 0.22, ..self.work }
    }

    /// 바뀐 곳의 바탕.
    pub fn change(&self, kind: PartKind) -> Rgba {
        match kind {
            PartKind::Changed => mix(self.work, if self.dark { 0.16 } else { 0.08 }, self.panel),
            PartKind::Added => mix(self.ok, if self.dark { 0.14 } else { 0.065 }, self.panel),
            PartKind::Removed => mix(self.ink, 0.07, self.panel),
            PartKind::Same => self.panel,
            PartKind::Fold => self.sunken,
        }
    }

    /// 바뀐 줄 안에서 바뀐 단어의 바탕.
    pub fn change_strong(&self, kind: PartKind) -> Rgba {
        match kind {
            PartKind::Changed => mix(self.work, 0.25, self.panel),
            PartKind::Added => mix(self.ok, 0.28, self.panel),
            _ => mix(self.ink, 0.17, self.panel),
        }
    }

    /// 찾아간 바뀐 곳의 테두리와 눈금.
    pub fn change_line(&self, kind: PartKind) -> Rgba {
        match kind {
            PartKind::Changed => mix(self.work, 0.7, self.panel),
            PartKind::Added => mix(self.ok, 0.7, self.panel),
            _ => mix(self.ink, 0.42, self.panel),
        }
    }

    pub fn code(&self, token: Token) -> Rgba {
        match token {
            Token::Keyword => self.work,
            Token::String => self.string,
            Token::Comment => self.faint,
            Token::Number => self.number,
            Token::Name => self.name,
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
