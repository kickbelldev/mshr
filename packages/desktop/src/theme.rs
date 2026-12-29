//! 색. 값은 지도 화면의 packages/ui/app/styles.css(--mm-*)와 같다: 바탕은 무채색이고 색은 작업 상태에만 쓴다.

use gpui::{Hsla, Rgba, WindowAppearance, rgb};

use crate::scene::Tone;

#[derive(Clone, Copy)]
pub struct Theme {
    pub bg: Rgba,
    pub panel: Rgba,
    pub sunken: Rgba,
    pub ink: Rgba,
    pub muted: Rgba,
    pub faint: Rgba,
    pub line: Rgba,
    pub line_strong: Rgba,
    ok: Rgba,
    pub fail: Rgba,
    work: Rgba,
    pub wait: Rgba,
    pub cache: Rgba,
}

/// a를 t만큼, 나머지는 b. CSS의 color-mix(in srgb, a t, b)와 같다.
pub fn mix(a: Rgba, t: f32, b: Rgba) -> Rgba {
    let at = |a: f32, b: f32| a * t + b * (1. - t);
    Rgba { r: at(a.r, b.r), g: at(a.g, b.g), b: at(a.b, b.b), a: at(a.a, b.a) }
}

pub const SANS: &str = if cfg!(target_os = "macos") { ".SystemUIFont" } else { "Inter" };
pub const MONO: &str = if cfg!(target_os = "macos") { "Menlo" } else { "DejaVu Sans Mono" };
pub const BRAND: u32 = 0xF25C1F;

impl Theme {
    pub fn of(appearance: WindowAppearance) -> Self {
        match appearance {
            WindowAppearance::Dark | WindowAppearance::VibrantDark => Self {
                bg: rgb(0x101113),
                panel: rgb(0x191a1d),
                sunken: rgb(0x25262a),
                ink: rgb(0xf2f2f3),
                muted: rgb(0xa5a8b0),
                faint: rgb(0x737883),
                line: rgb(0x292a2f),
                line_strong: rgb(0x45474f),
                ok: rgb(0x5cc48d),
                fail: rgb(0xff7a80),
                work: rgb(0x7fb0ff),
                wait: rgb(0xe6b450),
                cache: rgb(0x737883),
            },
            _ => Self {
                bg: rgb(0xfafafa),
                panel: rgb(0xffffff),
                sunken: rgb(0xf1f1f2),
                ink: rgb(0x17181c),
                muted: rgb(0x62656d),
                faint: rgb(0x989ba1),
                line: rgb(0xe9e9ec),
                line_strong: rgb(0xcfcfd4),
                ok: rgb(0x1f7a4d),
                fail: rgb(0xc8283c),
                work: rgb(0x2461c4),
                wait: rgb(0xb97800),
                cache: rgb(0x9a9da3),
            },
        }
    }

    pub fn tone(&self, tone: Tone) -> Rgba {
        match tone {
            Tone::Done => self.ok,
            Tone::Failed => self.fail,
            Tone::Blocked => mix(self.fail, 0.45, self.cache),
            Tone::Working => self.work,
            Tone::User | Tone::Lead | Tone::Member => self.wait,
            Tone::Queued => mix(self.work, 0.4, self.cache),
            Tone::Pending | Tone::Removed => self.line_strong,
        }
    }

    /// 점·막대용 색은 작은 글자로는 대비가 모자라 글자색 쪽으로 섞는다.
    pub fn tone_text(&self, tone: Tone) -> Rgba {
        mix(self.tone(tone), 0.72, self.ink)
    }

    /// 상태 타일의 바탕과 그림 색. 꽉 찬 색은 사용자가 손을 써야 하는 것과 실패만.
    pub fn tile(&self, tone: Tone, look: &str) -> (Hsla, Rgba) {
        match (tone, look) {
            (Tone::User | Tone::Failed, _) => (self.tone(tone).into(), self.panel),
            (_, "cached" | "skipped") => (mix(self.cache, 0.13, self.panel).into(), self.muted),
            (_, "done") => (mix(self.ok, 0.08, self.panel).into(), self.ok),
            (Tone::Pending | Tone::Removed, _) => (gpui::transparent_black(), self.faint),
            _ => (mix(self.tone(tone), 0.13, self.panel).into(), self.tone_text(tone)),
        }
    }
}

/// 작은 글로 적는 상태 가운데 색을 입혀 눈에 띄게 할 것.
pub fn loud(tone: Tone) -> bool {
    matches!(tone, Tone::Working | Tone::Failed | Tone::User | Tone::Lead | Tone::Member)
}
