//! 여러 화면이 같이 쓰는 조각: 아이콘, 상태 타일, 작업 한 줄, 서식 있는 글.

use std::{cell::RefCell, collections::HashMap, sync::Arc, time::Duration};

use gpui::{
    AnyElement, BoxShadow, Deferred, Div, ElementId, FontWeight, HighlightStyle, Image, ImageFormat, Rems, Rgba, SharedString, Stateful, TimedTransformation, Transformation, UnderlineStyle, deferred, div, hsla, img, percentage, point, prelude::*, px, rems, svg,
};

use crate::{
    pick::{self, Text},
    scene::{Block, BlockKind, Mark, Row, Tone},
    theme::{MONO, Theme, loud, mix},
};

/// 화면의 길이. 보통은 px와 같고, 배율을 바꾸는 그래프 안(graph.rs의 Scaled)에서는 그 배율만큼 커진다.
pub fn u(value: f32) -> Rems {
    rems(value / 16.)
}

/// 지도 화면의 선 아이콘(packages/ui/app/icons.tsx). 다리가 경로를 그대로 보낸다.
pub fn icon(path: &str, size: f32, stroke: f32, color: Rgba) -> gpui::Svg {
    drawing(&format!(r#"<path d="{path}"/>"#), size, stroke, color)
}

fn drawing(shapes: &str, size: f32, stroke: f32, color: Rgba) -> gpui::Svg {
    let data = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="{stroke}" stroke-linecap="round" stroke-linejoin="round">{shapes}</svg>"#
    );
    svg().data(data.as_bytes()).size(u(size)).flex_none().text_color(color)
}

/// 앱이 직접 쓰는 아이콘. 나머지는 다리가 보낸다.
pub const CLOSE: &str = "M6 6l12 12M18 6 6 18";
pub const PLUS: &str = "M12 5v14M5 12h14";
pub const MINUS: &str = "M5 12h14";
pub const FIT: &str = "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5";
pub const FOLDER: &str = "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z";
pub const PROJECT: &str = "M12 3.5 21 8l-9 4.5L3 8zM3 12l9 4.5 9-4.5M3 16l9 4.5 9-4.5";
pub const MORE: &str = "M6 12h.01M12 12h.01M18 12h.01";
pub const CHEVRON: &str = "m7 10 5 5 5-5";
pub const FOLD_UP: &str = "m7 14 5-5 5 5";
pub const GRAPH: &str = "M3 9h6v6H3zM15 3h6v6h-6zM15 15h6v6h-6zM9 12h3M15 6h-3v12h3";
pub const NEXT: &str = "m10 7 5 5-5 5";
pub const COPY: &str = "M9 9h11v11H9zM5 15H4V4h11v1";
pub const CODE: &str = "m8.5 7.5-5 4.5 5 4.5M15.5 7.5l5 4.5-5 4.5";
pub const DOWN: &str = "M12 5v14M6 13l6 6 6-6";
pub const SPLIT: &str = "M4.5 5h15v14h-15zM12 5v14";
pub const UNIFIED: &str = "M4.5 5h15v14h-15zM8 10h8M8 14h8";
pub const RENAME: &str = "M4 12h15M13 6l6 6-6 6";
pub const BRANCH: &str = "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9";
pub const SEARCH: &str = "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.3 15.3 20 20";
pub const PENCIL: &str = "M4.500 19.500l1-4.500L16 4.500l3.500 3.500L9 18.500z";
pub const ARCHIVE: &str = "M4 8h16v12H4zM3 4h18v4H3zM10 12h4";
pub const PULL: &str = "M6 8.500v7M6 8.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM6 20.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM18 20.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM18 15.500V9a3 3 0 0 0-3-3h-3M14.500 3.500 12 6l2.500 2.500";
pub const OUT: &str = "M10 5H5v14h14v-5M13.500 4.500h6v6M19 5l-8.500 8.500";
pub const PROMPT: &str = "m6 8 4 4-4 4M12.500 16.500h6";
pub const CLIP: &str = "m19.5 11.5-7.600 7.600a4.700 4.700 0 0 1-6.650-6.650l7.800-7.800a3.150 3.150 0 0 1 4.450 4.450l-7.700 7.700a1.550 1.550 0 0 1-2.200-2.200l7-7";
pub const FILE: &str = "M6.500 3.500h7l4 4v13h-11zM13.500 3.500v4h4";
pub const TRASH: &str = "M5 7h14M9.500 7V4h5v3M7 7l1 13h8l1-13";
pub const CHECK: &str = "m5 12 4.5 4.5L19 7";
pub const UP: &str = "M12 19V5M6 11l6-6 6 6";
pub const STOP: &str = "M8 6.5h8a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 16V8A1.5 1.5 0 0 1 8 6.5z";
pub const BOOK: &str = "M12 6.5C10.3 5.2 7.8 4.5 4 4.5v13c3.8 0 6.3.7 8 2 1.7-1.3 4.2-2 8-2v-13c-3.8 0-6.3.7-8 2zM12 6.5v13";
pub const SHIELD: &str = "M12 3l7 2.6v6c0 4.4-2.9 7.7-7 9.4-4.1-1.7-7-5-7-9.4v-6z";
pub const TALK: &str = "M5.6 4.5h12.8c1.3 0 2.3 1 2.3 2.3v7.4c0 1.3-1 2.3-2.3 2.3H11l-4.5 3.8v-3.8h-.9c-1.3 0-2.3-1-2.3-2.3V6.8c0-1.3 1-2.3 2.3-2.3z";

/// 실행하는 쪽의 로고. 같은 그림을 매번 다시 풀지 않게 한 번 만든 것을 둔다.
pub fn logo(source: &SharedString, size: f32) -> gpui::Img {
    img(drawn(source)).size(u(size)).flex_none()
}

fn drawn(source: &SharedString) -> Arc<Image> {
    thread_local!(static SEEN: RefCell<HashMap<SharedString, Arc<Image>>> = RefCell::default());
    SEEN.with_borrow_mut(|seen| {
        seen.entry(source.clone())
            .or_insert_with(|| {
                // 원본은 글자 크기(1em)로 그린다. 확대해도 흐려지지 않게 크게 풀어 둔다.
                let large = source.replace("height=\"1em\"", "height=\"64\"").replace("width=\"1em\"", "width=\"64\"");
                Arc::new(Image::from_bytes(ImageFormat::Svg, large.into_bytes()))
            })
            .clone()
    })
}

pub fn mark(mark: &Mark, size: f32, theme: &Theme) -> AnyElement {
    match (&mark.logo, &mark.icon) {
        (Some(source), _) => logo(source, size).into_any_element(),
        (None, Some(path)) => icon(path, size, 2., theme.muted).into_any_element(),
        _ => div().into_any_element(),
    }
}

/// 상태 그림: 동그라미 안에 그 상태의 아이콘. 일하는 중이면 돌고, 아직 하지 않은 작업은 점선이다.
/// 도는 그림은 화면을 다시 그리지 않고 움직인다.
pub fn state(tone: Tone, look: &str, path: &str, size: f32, theme: &Theme) -> gpui::Svg {
    let color = if matches!(look, "cached" | "skipped") { theme.faint } else { theme.tone(tone) };
    match look {
        "working" => drawing(r#"<circle cx="12" cy="12" r="9.3" opacity=".28"/><path d="M12 2.7a9.3 9.3 0 0 1 9.3 9.3"/><circle cx="12" cy="12" r="2.4" fill="black" stroke="none"/>"#, size, 2.2, color)
            .with_timed_transformation(
                TimedTransformation::rotation(Duration::from_millis(1600), Transformation::default()).to(Transformation::rotate(percentage(1.))).with_max_fps(30.),
            ),
        "pending" => drawing(r#"<circle cx="12" cy="12" r="9.3" stroke-dasharray="3.3 3.19"/>"#, size, 2.2, color),
        _ => drawing(&format!(r#"<circle cx="12" cy="12" r="9.3"/><path transform="translate(3.36 3.36) scale(.72)" stroke-width="3" d="{path}"/>"#), size, 2.2, color),
    }
}

pub fn status(row: &Row, size: f32, theme: &Theme) -> gpui::Svg {
    state(row.tone, &row.look, &row.icon, size, theme)
}

pub fn heading(text: impl Into<SharedString>, count: Option<usize>, theme: &Theme) -> Div {
    div()
        .flex()
        .gap(u(6.))
        .text_size(u(12.8))
        .font_weight(FontWeight::SEMIBOLD)
        .child(text.into())
        .children(count.map(|n| div().text_color(theme.muted).font_weight(FontWeight::NORMAL).child(n.to_string())))
}

/// 누르면 그 작업을 고르는 한 줄.
pub fn row(id: impl Into<ElementId>, row: &Row, under: Option<SharedString>, theme: &Theme) -> Stateful<Div> {
    let hover = theme.sunken;
    div()
        .id(id)
        .flex()
        .items_center()
        .gap(u(10.))
        .cursor_pointer()
        .hover(move |style| style.bg(hover))
        .child(status(row, 16., theme))
        .child(
            div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w_0()
                .gap(u(1.))
                .child(div().text_size(u(13.5)).font_weight(FontWeight::SEMIBOLD).line_clamp(2).child(row.title.clone()))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(u(6.))
                        .text_size(u(12.))
                        .text_color(theme.muted)
                        .child(mark(&row.mark, 14., theme))
                        .children(row.by.clone().map(|by| div().min_w_0().truncate().child(by)))
                        .child(match under {
                            Some(text) => div().flex_1().min_w_0().truncate().child(text),
                            None => note(row, theme),
                        }),
                ),
        )
}

pub fn note(row: &Row, theme: &Theme) -> Div {
    div()
        .flex_none()
        .whitespace_nowrap()
        .child(row.note.clone())
        .when(loud(row.tone), |this| this.text_color(theme.tone_text(row.tone)))
}

pub fn button(id: impl Into<ElementId>, theme: &Theme) -> Stateful<Div> {
    let hover = theme.muted;
    div()
        .id(id)
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .gap(u(6.))
        .h(u(32.))
        .min_w(u(32.))
        .px(u(12.))
        .rounded(u(8.))
        .border_1()
        .border_color(theme.line_strong)
        .bg(theme.panel)
        .text_size(u(13.))
        .font_weight(FontWeight::MEDIUM)
        .whitespace_nowrap()
        .cursor_pointer()
        .hover(move |style| style.border_color(hover))
}

/// 그 자리에서 가장 먼저 누를 단추. 아직 누를 수 없으면 흐리다.
pub fn primary(id: impl Into<ElementId>, ready: bool, theme: &Theme) -> Stateful<Div> {
    let button = button(id, theme);
    if ready {
        button.bg(theme.ink).border_color(theme.ink).text_color(theme.panel)
    } else {
        button.cursor_default().border_color(gpui::transparent_black()).bg(mix(theme.ink, 0.08, theme.panel)).text_color(theme.faint)
    }
}

/// 켜고 끄는 네모.
pub fn check(on: bool, theme: &Theme) -> Div {
    div()
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .size(px(15.))
        .rounded(px(4.))
        .border_1()
        .border_color(if on { theme.ink } else { theme.faint })
        .bg(if on { theme.ink } else { theme.panel })
        .when(on, |this| this.child(icon(CHECK, 11., 3.4, theme.panel)))
}

/// 다른 것을 가리고 묻는 창.
pub fn sheet(id: impl Into<ElementId>, width: f32, theme: &Theme) -> Stateful<Div> {
    div().id(id).occlude().flex().flex_col().gap(px(8.)).w(px(width)).p(px(20.)).rounded(px(12.)).border_1().border_color(theme.line).bg(theme.panel).shadow_lg()
}

/// 그 창을 화면 한가운데에, 나머지를 어둡게 하고 띄운다.
pub fn over(sheet: impl IntoElement) -> Deferred {
    deferred(div().absolute().inset_0().occlude().flex().items_center().justify_center().bg(gpui::black().opacity(0.18)).child(sheet)).with_priority(2)
}

/// 누른 자리에 뜨는 목록.
pub fn menu(id: impl Into<ElementId>, theme: &Theme) -> Stateful<Div> {
    div().id(id).min_w(px(240.)).max_w(px(360.)).p(px(4.)).rounded(px(10.)).border_1().border_color(theme.line).bg(theme.panel).shadow_lg().occlude()
}

/// 단추 아래에 펼치는 목록.
pub fn dropdown(id: impl Into<ElementId>, theme: &Theme) -> Stateful<Div> {
    menu(id, theme).absolute().top(px(34.)).left(px(0.))
}

/// 목록의 한 줄.
pub fn menu_item(id: impl Into<ElementId>, theme: &Theme) -> Stateful<Div> {
    let hover = theme.sunken;
    div().id(id).flex().items_center().gap(px(8.)).px(px(10.)).py(px(6.)).rounded(px(6.)).text_size(px(13.)).whitespace_nowrap().cursor_pointer().hover(move |style| style.bg(hover))
}

/// 여럿 가운데 하나를 고르는 줄.
pub fn choice(id: impl Into<ElementId>, on: bool, text: impl Into<SharedString>, theme: &Theme) -> Stateful<Div> {
    menu_item(id, theme)
        .child(div().flex_1().min_w_0().truncate().child(text.into()))
        .when(on, |this| this.font_weight(FontWeight::SEMIBOLD).child(icon(CHECK, 14., 2.4, theme.ink)))
}

pub fn menu_rule(theme: &Theme) -> Div {
    div().h(px(1.)).my(px(4.)).bg(theme.line)
}

/// 테두리 없이 그림만 있는 단추.
pub fn plain(id: impl Into<ElementId>, path: &str, theme: &Theme) -> Stateful<Div> {
    let hover = mix(theme.ink, 0.07, theme.panel);
    div().id(id).flex().flex_none().items_center().justify_center().size(u(28.)).rounded(u(7.)).cursor_pointer().hover(move |style| style.bg(hover)).child(icon(path, 16., 2., theme.muted))
}

/// 그래프 위에 떠 있는 판.
pub fn floating(theme: &Theme) -> Div {
    div().bg(theme.panel).border_1().border_color(theme.line_strong).rounded(u(14.)).shadow(lifted())
}

pub fn lifted() -> Vec<BoxShadow> {
    let shadow = |y: f32, blur: f32, alpha: f32| BoxShadow { color: hsla(0.64, 0.13, 0.09, alpha), offset: point(px(0.), px(y)), blur_radius: px(blur), spread_radius: px(0.), inset: false };
    vec![shadow(1., 2., 0.05), shadow(8., 24., 0.07)]
}

/// 서식 있는 글. id는 고른 곳과 누른 링크를 찾는 이름이라 화면에서 하나뿐이어야 한다.
pub fn blocks(id: impl Into<SharedString>, blocks: &[Block], theme: &Theme) -> Div {
    let id = id.into();
    let mut column = div().flex().flex_col().min_w_0().gap(u(6.));
    for (index, block) in blocks.iter().enumerate() {
        let text = runs(format!("{id}/{index}").into(), block, theme);
        column = column.child(match block.kind {
            BlockKind::Text => div().child(text),
            BlockKind::Heading => div().font_weight(FontWeight::BOLD).child(text),
            BlockKind::Quote => div().pl(u(10.)).border_l_2().border_color(theme.line_strong).text_color(theme.muted).child(text),
            BlockKind::Code => div().p(u(8.)).rounded(u(6.)).bg(theme.sunken).font_family(MONO).text_size(u(11.5)).line_height(u(17.)).child(text),
            BlockKind::Item => div()
                .flex()
                .gap(u(7.))
                .pl(u(block.depth as f32 * 14.))
                .child(div().flex_none().text_color(theme.muted).child(block.mark.clone().unwrap_or_default()))
                .child(div().flex_1().min_w_0().child(text)),
        });
    }
    column
}

fn runs(id: SharedString, block: &Block, theme: &Theme) -> Text {
    let mut text = String::new();
    let mut highlights = vec![];
    let mut links = vec![];
    for run in &block.runs {
        let range = text.len()..text.len() + run.text.len();
        text.push_str(&run.text);
        let mut style = HighlightStyle::default();
        if run.bold {
            style.font_weight = Some(FontWeight::BOLD);
        }
        if run.code {
            style.background_color = Some(theme.sunken.into());
        }
        // 브라우저로 여는 것은 웹 주소뿐이다. 글에 적힌 다른 주소(file: 등)는 글자로만 보인다.
        if let Some(link) = run.link.as_ref().filter(|link| link.starts_with("https://") || link.starts_with("http://")) {
            style.underline = Some(UnderlineStyle { thickness: px(1.), color: Some(theme.muted.into()), wavy: false });
            links.push((range.clone(), link.clone()));
        }
        if style != HighlightStyle::default() && !range.is_empty() {
            highlights.push((range, style));
        }
    }
    let text = pick::text(id, text).highlights(highlights).links(links);
    match block.kind {
        BlockKind::Item => text.item(format!("{}{} ", "  ".repeat(block.depth), block.mark.as_deref().unwrap_or("-"))),
        _ => text,
    }
}
