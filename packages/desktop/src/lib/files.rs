//! 파일의 종류와 바뀐 모양을 적는 법. 결과, 컨텍스트, 태스크의 화면이 함께 쓴다.

use gpui::{Div, ElementId, Rgba, Stateful, div, prelude::*, px};

use super::{
    parts::{CODE, DOC, FILE, Hint, MINUS, PENCIL, PICTURE, PLUS, RENAME, TABLE, icon},
    theme::Theme,
    wire::{How, Kind, Tone},
};

/// 더하고 뺀 줄 수. 없는 쪽은 적지 않는다.
pub fn counts(added: usize, removed: usize, theme: &Theme) -> Div {
    let count = |sign: &str, n: usize, tone| (n > 0).then(|| div().text_color(theme.tone(tone)).child(format!("{sign}{n}")));
    div().flex().flex_none().gap(px(5.)).text_size(px(12.)).children(count("+", added, Tone::Done)).children(count("−", removed, Tone::Failed))
}

pub fn color_of(how: How, theme: &Theme) -> Rgba {
    match how {
        How::Added => theme.tone(Tone::Done),
        How::Changed => theme.tone(Tone::Working),
        How::Deleted => theme.tone(Tone::Failed),
        How::Renamed => theme.muted,
    }
}

pub fn name_of(how: How) -> &'static str {
    match how {
        How::Added => say!("Newly made"),
        How::Changed => say!("Changed"),
        How::Deleted => say!("Deleted"),
        How::Renamed => say!("Renamed"),
    }
}

/// 결과를 새로 만들었는지, 고쳤는지, 지웠는지, 옮겼는지. 올려놓으면 글로 말한다.
/// 코드는 줄 수가 함께 있어 복잡하므로 이 그림 대신 파일 이름의 색으로 나눈다.
pub fn how(id: impl Into<ElementId>, how: How, theme: &Theme) -> Stateful<Div> {
    let path = match how {
        How::Added => PLUS,
        How::Changed => PENCIL,
        How::Deleted => MINUS,
        How::Renamed => RENAME,
    };
    let (color, name) = (color_of(how, theme), name_of(how));
    div()
        .id(id)
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .size(px(18.))
        .rounded(px(5.))
        .bg(Rgba { a: 0.12, ..color })
        .tooltip(move |_, cx| Hint::view(name, cx))
        .child(icon(path, 12., 2.6, color))
}

/// 결과의 종류를 알려 주는 그림.
pub fn sign_of(kind: Kind) -> &'static str {
    match kind {
        Kind::Doc => DOC,
        Kind::Table => TABLE,
        Kind::Image => PICTURE,
        Kind::File => FILE,
        Kind::Code => CODE,
    }
}
