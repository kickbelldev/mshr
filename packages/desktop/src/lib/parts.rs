//! 여러 화면이 같이 쓰는 조각: 아이콘, 상태 타일, 작업 한 줄, 서식 있는 글.

use std::{cell::RefCell, collections::HashMap, path::PathBuf, sync::Arc, time::Duration};

use gpui::{
    AnyElement, BoxShadow, Context, Deferred, Div, ElementId, FontWeight, HighlightStyle, Image, ImageFormat, Rems, Rgba, SharedString, Stateful, TimedTransformation, Transformation, UnderlineStyle, Window, deferred, div, hsla, img, percentage, point, prelude::*, px, rems, svg,
};

use super::{pick::{self, FollowFile, Link, OpenNote, Text}, theme::{MONO, SANS, Theme, loud, mix}, wire::{Block, BlockKind, Mark, Picture, Row, Run, Tone}};

/// 화면의 길이. 보통은 px와 같고, 배율을 바꾸는 지도 안에서는 그 배율만큼 커진다.
pub fn u(value: f32) -> Rems {
    rems(value / 16.)
}

/// 목록과 작업의 맨 윗줄. 창 단추(main.rs의 traffic_light_position)가 그 가운데에 온다.
pub const TOP: f32 = 52.;

/// 지도 화면의 선 아이콘(packages/ui/app/icons.tsx). 백본이 경로를 그대로 보낸다.
pub fn icon(path: &str, size: f32, stroke: f32, color: Rgba) -> gpui::Svg {
    drawing(&format!(r#"<path d="{path}"/>"#), size, stroke, color)
}

fn drawing(shapes: &str, size: f32, stroke: f32, color: Rgba) -> gpui::Svg {
    let data = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="{stroke}" stroke-linecap="round" stroke-linejoin="round">{shapes}</svg>"#
    );
    svg().data(data.as_bytes()).size(u(size)).flex_none().text_color(color)
}

/// 앱이 직접 쓰는 아이콘. 나머지는 백본이 보낸다.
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
pub const BACK: &str = "m14 7-5 5 5 5";
pub const NEXT: &str = "m10 7 5 5-5 5";
pub const CLOCK: &str = "M12 20.500a8.500 8.500 0 1 0 0-17 8.500 8.500 0 0 0 0 17zM12 7.500V12l3 2";
pub const COPY: &str = "M9 9h11v11H9zM5 15H4V4h11v1";
pub const BOX: &str = "M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8";
pub const DOC: &str = "M13.500 3.500H6.500v17h11v-13zM13.500 3.500v4h4M9 12h6M9 15.500h6";
pub const TABLE: &str = "M4 5h16v14H4zM4 10h16M4 14.500h16M10 5v14";
pub const PICTURE: &str = "M4 5h16v14H4zM4 16l4.500-4.500 4 4L15 13l5 4.500M15.500 9.500h.01";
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
pub const NEW_FILE: &str = "M13.500 3.500H6.500v17h11v-13zM13.500 3.500v4h4M12 11v6M9 14h6";
pub const LINK: &str = "M10 13.500a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10.500a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1";
pub const SLIDERS: &str = "M4 8h9M17 8h3M4 16h3M11 16h9M15 6v4M9 14v4";
pub const UNDO: &str = "M9 14 4.500 9.500 9 5M5 9.500h9a5 5 0 0 1 0 10h-3";
pub const REDO: &str = "m15 14 4.500-4.500L15 5M19 9.500h-9a5 5 0 0 0 0 10h3";
pub const AGAIN: &str = "M19 5v5h-5M18.500 10A7.500 7.500 0 1 0 19.500 13.500";
pub const FILE: &str = "M6.500 3.500h7l4 4v13h-11zM13.500 3.500v4h4";
pub const TRASH: &str = "M5 7h14M9.500 7V4h5v3M7 7l1 13h8l1-13";
pub const CHECK: &str = "m5 12 4.5 4.5L19 7";
pub const CHECKED: &str = "M4.5 4.5h15v15h-15zM8.500 12l2.500 2.500 4.500-5";
pub const UP: &str = "M12 19V5M6 11l6-6 6 6";
pub const STOP: &str = "M8 6.5h8a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 16V8A1.5 1.5 0 0 1 8 6.5z";
pub const BOOK: &str = "M12 6.5C10.3 5.2 7.8 4.5 4 4.5v13c3.8 0 6.3.7 8 2 1.7-1.3 4.2-2 8-2v-13c-3.8 0-6.3.7-8 2zM12 6.5v13";
pub const GLOBE: &str = "M12 20.500a8.500 8.500 0 1 0 0-17 8.500 8.500 0 0 0 0 17zM3.500 12h17M12 3.500c2.300 2.400 3.400 5.200 3.400 8.500s-1.100 6.100-3.400 8.500c-2.300-2.400-3.400-5.200-3.400-8.500s1.100-6.100 3.400-8.500z";
pub const TALK: &str = "M5.6 4.5h12.8c1.3 0 2.3 1 2.3 2.3v7.4c0 1.3-1 2.3-2.3 2.3H11l-4.5 3.8v-3.8h-.9c-1.3 0-2.3-1-2.3-2.3V6.8c0-1.3 1-2.3 2.3-2.3z";
pub const PLUG: &str = "M9 3.500V8M15 3.500V8M6.500 8h11v3.500a5.500 5.500 0 0 1-11 0zM12 17v3.500";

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

/// 상태 그림. 끝난 것은 체크만, 아직 차례가 아닌 것은 옅은 동그라미만 그린다. 꽉 찬 동그라미는 사용자가 볼 것(물음과 실패)뿐이다.
/// 도는 그림은 화면을 다시 그리지 않고 움직인다.
pub fn state(tone: Tone, look: &str, path: &str, size: f32, theme: &Theme) -> gpui::Svg {
    let color = match look {
        "cached" | "skipped" => theme.faint,
        "pending" | "blocked" => theme.edge,
        _ => theme.tone(tone),
    };
    let inside = |shape: &str| format!(r#"{shape}<path transform="translate(3.6 3.6) scale(.7)" stroke-width="2.6" d="{path}"/>"#);
    let ring = r#"<circle cx="12" cy="12" r="8.5"/>"#;
    match look {
        "done" => drawing(&format!(r#"<path d="{path}"/>"#), size, 2.4, color),
        "working" => drawing(r#"<circle cx="12" cy="12" r="8.5" opacity=".22"/><path d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5"/>"#, size, 2.4, color)
            .with_timed_transformation(
                TimedTransformation::rotation(Duration::from_millis(1600), Transformation::default()).to(Transformation::rotate(percentage(1.))).with_max_fps(30.),
            ),
        "pending" => drawing(r#"<circle cx="12" cy="12" r="7.5"/>"#, size, 1.8, color),
        // 그림은 한 가지 색이라, 안의 글자는 동그라미에서 파낸다.
        _ if loud(tone) => drawing(
            &format!(r#"<mask id="cut" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><circle cx="12" cy="12" r="9.5" fill="white" stroke="none"/><path transform="translate(3 3) scale(.75)" stroke="black" stroke-width="3.2" d="{path}"/></mask><circle cx="12" cy="12" r="9.5" fill="black" stroke="none" mask="url(#cut)"/>"#),
            size,
            2.,
            color,
        ),
        _ => drawing(&inside(ring), size, 1.8, color),
    }
}

/// 여럿 가운데 얼마나 끝났는지(share, 0~1)를 채운 고리.
pub fn progress(share: f32, size: f32, theme: &Theme) -> gpui::Svg {
    let around = 2. * std::f32::consts::PI * 8.5;
    // 하나도 끝나지 않았어도 시작했다는 것은 보인다.
    let filled = around * share.clamp(0.06, 1.);
    drawing(&format!(r#"<circle cx="12" cy="12" r="8.5" opacity=".22"/><circle cx="12" cy="12" r="8.5" transform="rotate(-90 12 12)" stroke-dasharray="{filled:.1} {around:.1}"/>"#), size, 2.6, theme.work)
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
        .rounded(u(9.))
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

/// 넓은 판의 윗줄: 무엇을 보는지와 그 옆의 한마디. 단추는 뒤에 붙인다. mark: 한마디 앞의 그림.
pub fn pane_head(name: impl Into<SharedString>, mark: Option<&str>, about: impl Into<SharedString>, theme: &Theme) -> Div {
    div()
        .flex()
        .flex_none()
        .items_center()
        .gap(px(10.))
        .h(px(46.))
        .pl(px(20.))
        .pr(px(10.))
        .border_b_1()
        .border_color(theme.line)
        .child(div().min_w_0().max_w(px(280.)).flex_none().truncate().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).child(name.into()))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .flex_1()
                .min_w_0()
                .text_size(px(12.5))
                .text_color(theme.faint)
                .children(mark.map(|path| icon(path, 14., 1.8, theme.faint)))
                .child(div().min_w_0().truncate().child(about.into())),
        )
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

/// 나란히 놓고 하나를 고르는 단추들의 바탕.
pub fn segments(theme: &Theme) -> Div {
    div().flex().flex_none().p(px(2.)).rounded(px(9.)).bg(theme.tint(0.05, theme.panel))
}

pub fn segment(id: impl Into<ElementId>, here: bool, text: impl Into<SharedString>, theme: &Theme) -> Stateful<Div> {
    div()
        .id(id)
        .flex()
        .items_center()
        .h(px(26.))
        .px(px(9.))
        .rounded(px(7.))
        .text_size(px(12.5))
        .whitespace_nowrap()
        .cursor_pointer()
        .map(|this| if here { this.bg(theme.panel).shadow_sm().font_weight(FontWeight::MEDIUM) } else { this.text_color(theme.muted) })
        .child(text.into())
}

pub fn menu_rule(theme: &Theme) -> Div {
    div().h(px(1.)).my(px(4.)).bg(theme.line)
}

/// 테두리 없이 그림만 있는 단추.
pub fn plain(id: impl Into<ElementId>, path: &str, theme: &Theme) -> Stateful<Div> {
    sign(id, path, 16., theme.muted, theme)
}

/// 그림의 크기와 색을 고른 plain. 어느 바탕에 놓아도 되게, 올려놓으면 비치는 색을 깐다.
pub fn sign(id: impl Into<ElementId>, path: &str, size: f32, color: Rgba, theme: &Theme) -> Stateful<Div> {
    let hover = Rgba { a: 0.07, ..theme.ink };
    div().id(id).flex().flex_none().items_center().justify_center().size(u(28.)).rounded(u(7.)).cursor_pointer().hover(move |style| style.bg(hover)).child(icon(path, size, 2., color))
}

/// 고른 것을 보이고 누르면 목록을 펼치는, 테두리 없는 단추.
pub fn chip(id: impl Into<ElementId>, theme: &Theme) -> Stateful<Div> {
    let hover = Rgba { a: 0.06, ..theme.ink };
    div().id(id).flex().flex_none().items_center().gap(px(6.)).h(px(32.)).px(px(9.)).rounded(px(9.)).text_size(px(13.)).whitespace_nowrap().cursor_pointer().hover(move |style| style.bg(hover))
}

/// 그래프 위에 떠 있는 판.
pub fn floating(theme: &Theme) -> Div {
    div().bg(theme.panel).border_1().border_color(theme.line).rounded(u(18.)).shadow(lifted())
}

fn shadow(y: f32, blur: f32, alpha: f32) -> BoxShadow {
    BoxShadow { color: hsla(0.64, 0.13, 0.09, alpha), offset: point(px(0.), px(y)), blur_radius: px(blur), spread_radius: px(0.), inset: false }
}

pub fn lifted() -> Vec<BoxShadow> {
    vec![shadow(1., 2., 0.05), shadow(8., 24., 0.08)]
}

/// 바탕에 놓인 카드의 그림자. 떠 있는 것보다 옅다. high: 지금 볼 것이 있는 카드
pub fn resting(high: bool) -> Vec<BoxShadow> {
    // 가까이 놓인 카드끼리 그림자가 겹쳐도 바탕이 지저분해지지 않을 만큼만.
    if high { vec![shadow(1., 2., 0.05), shadow(4., 10., 0.045)] } else { vec![shadow(1., 2., 0.04)] }
}

/// 서식 있는 글. id는 고른 곳과 누른 링크를 찾는 이름이라 화면에서 하나뿐이어야 한다.
pub fn blocks(id: impl Into<SharedString>, blocks: &[Block], theme: &Theme) -> Div {
    let id = id.into();
    let mut column = div().flex().flex_col().min_w_0().gap(u(6.));
    for (index, block) in blocks.iter().enumerate() {
        let id = format!("{id}/{index}");
        let text = runs(id.clone().into(), block, theme);
        column = column.child(match block.kind {
            BlockKind::Table => table(&id, &block.rows, 1., theme),
            BlockKind::Rule => div().h(px(1.)).my(u(4.)).bg(theme.line),
            BlockKind::Image => div().children(block.picture.as_ref().map(|picture| photo(picture, 320., 240.))),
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

/// 표의 자리마다 [날짜나 버전 같은 낱말이 끊기지 않는 폭, 거기에 더하면 줄도 넘어가지 않을 폭]. 주소처럼 긴 낱말은 끊는다.
fn columns(rows: &[Vec<Vec<Run>>]) -> Vec<[f32; 2]> {
    // 글꼴을 재지 않고 넉넉히 어림한다.
    let wide = |text: &str| text.chars().map(|c| if c as u32 >= 0x1100 { 13. } else if c.is_uppercase() || "mw@%".contains(c) { 10.5 } else { 7.8 }).sum::<f32>();
    let widest = |texts: &mut dyn Iterator<Item = &str>| texts.map(wide).fold(0., f32::max);
    let each = |column: usize| {
        let texts: Vec<String> = rows.iter().filter_map(|row| row.get(column)).map(|cell| cell.iter().map(|run| &*run.text).collect()).collect();
        let word = widest(&mut texts.iter().flat_map(|text| text.split_whitespace())).clamp(20., 100.);
        let line = widest(&mut texts.iter().flat_map(|text| text.lines())).clamp(word, 250.);
        [word + 24., line - word]
    };
    (0..rows.iter().map(Vec::len).max().unwrap_or(0)).map(each).collect()
}

/// 표. 자리마다 낱말이 들어갈 폭을 먼저 주고 남는 폭은 글이 긴 자리에 더 준다. 그만한 폭도 없으면 함께 좁힌다. size: 글자 크기의 배수.
pub fn table(id: &str, rows: &[Vec<Vec<Run>>], size: f32, theme: &Theme) -> Div {
    let widths = columns(rows);
    let line = |(at, row): (usize, &Vec<Vec<Run>>)| {
        let cell = |(column, [word, more]): (usize, &[f32; 2])| {
            let text = row.get(column).map(|cell| rich(format!("{id}/{at}/{column}").into(), cell, theme).line(0));
            let mut cell = div().debug_selector(|| format!("{id}/{at}/{column}")).flex_basis(u(word * size)).min_w_0().px(u(12. * size)).py(u(6. * size)).when(column == 0, |this| this.font_weight(FontWeight::MEDIUM)).children(text);
            // 줄마다 따로 나누지만 값이 같아 자리가 맞는다. 모두 짧으면 고루 넓힌다.
            cell.style().flex_grow = Some(more + 1.);
            cell.style().flex_shrink = Some(1.);
            cell
        };
        div().flex().when(at > 0, |this| this.border_t_1().border_color(theme.line)).when(at == 0, |this| this.bg(theme.tint(0.03, theme.panel)).text_color(theme.muted).font_weight(FontWeight::MEDIUM)).children(widths.iter().enumerate().map(cell))
    };
    div().flex().flex_col().rounded(u(8.)).border_1().border_color(theme.line).overflow_hidden().text_size(u(12.8 * size)).line_height(u(19. * size)).children(rows.iter().enumerate().map(line))
}

/// 한글처럼 넓은 글자는 두 칸으로 센다.
pub fn cells(text: &str) -> usize {
    text.chars().map(|c| if c as u32 >= 0x1100 { 2 } else { 1 }).sum()
}

/// 이 폭과 높이 안에 들게 줄인 그림. 키우지는 않는다.
pub fn photo(picture: &Picture, width: f32, height: f32) -> gpui::Img {
    let scale = (width / picture.width).min(height / picture.height).min(1.);
    img(PathBuf::from(picture.file.as_ref())).flex_none().w(px(picture.width * scale)).h(px(picture.height * scale))
}

pub fn runs(id: SharedString, block: &Block, theme: &Theme) -> Text {
    let text = rich(id, &block.runs, theme);
    match block.kind {
        BlockKind::Item => text.item(format!("{}{} ", "  ".repeat(block.depth), block.mark.as_deref().unwrap_or("-"))),
        _ => text,
    }
}

/// 서식만 입힌 한 줄의 글.
pub fn rich(id: SharedString, runs: &[Run], theme: &Theme) -> Text {
    let mut text = String::new();
    let mut highlights = vec![];
    let mut links = vec![];
    for run in runs {
        let range = text.len()..text.len() + run.text.len();
        text.push_str(&run.text);
        let mut style = HighlightStyle::default();
        if run.bold {
            style.font_weight = Some(FontWeight::BOLD);
        }
        if run.code {
            style.background_color = Some(theme.sunken.into());
        }
        // 브라우저로 여는 것은 웹 주소뿐이다.
        let web = run.link.clone().filter(|link| link.starts_with("https://") || link.starts_with("http://")).map(Link::Web);
        if let Some(link) = web.or_else(|| run.file.clone().map(|file| Link::File(FollowFile(file)))) {
            style.underline = Some(UnderlineStyle { thickness: px(1.), color: Some(theme.muted.into()), wavy: false });
            links.push((range.clone(), link));
        }
        if let Some(note) = &run.note {
            style.color = Some(if run.missing { theme.faint } else { theme.work }.into());
            if run.missing {
                style.underline = Some(UnderlineStyle { thickness: px(1.), color: Some(theme.line_strong.into()), wavy: false });
            }
            links.push((range.clone(), Link::Note(OpenNote { note: note.clone(), missing: run.missing })));
        }
        if style != HighlightStyle::default() && !range.is_empty() {
            highlights.push((range, style));
        }
    }
    pick::text(id, text).highlights(highlights).links(links)
}

/// 작고 흐린 글.
pub fn small(theme: &Theme) -> Div {
    div().text_size(px(12.5)).line_height(px(18.)).text_color(theme.muted)
}

/// 테두리로 묶은 줄들.
pub fn list(theme: &Theme) -> Div {
    div().flex().flex_col().flex_none().rounded(px(12.)).border_1().border_color(theme.line).bg(theme.panel).overflow_hidden()
}

/// 판의 남은 자리를 다 쓰고, 넘치면 그 안에서 스크롤되는 것.
pub fn scrolled(id: &'static str, child: Div) -> Stateful<Div> {
    div().id(id).flex_1().min_h_0().overflow_y_scroll().child(div().flex().flex_col().items_center().px(px(36.)).pt(px(24.)).pb(px(48.)).child(child))
}

/// 누르면 그리로 가는 한 줄.
pub fn line(id: impl Into<SharedString>, theme: &Theme) -> Stateful<Div> {
    let hover = theme.sunken;
    div().id(id.into()).flex().flex_none().items_center().gap(px(10.)).h(px(30.)).px(px(8.)).rounded(px(8.)).text_size(px(13.)).cursor_pointer().hover(move |style| style.bg(hover))
}

/// 단추 위에 잠시 뜨는 설명.
pub struct Hint(SharedString);

impl Hint {
    pub fn view(text: impl Into<SharedString>, cx: &mut gpui::App) -> gpui::AnyView {
        cx.new(|_| Self(text.into())).into()
    }
}

impl Render for Hint {
    fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::of(window.appearance());
        div().px(px(8.)).py(px(4.)).rounded(px(6.)).bg(theme.ink).text_color(theme.panel).font_family(SANS).text_size(px(12.)).child(self.0.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(rows: &[&[&str]]) -> Vec<Vec<Vec<Run>>> {
        rows.iter().map(|row| row.iter().map(|text| vec![Run { text: text.to_string().into(), bold: false, code: false, link: None, file: None, note: None, missing: false }]).collect()).collect()
    }

    struct Sheet(f32, Vec<Vec<Vec<Run>>>);

    impl gpui::Render for Sheet {
        fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
            div().flex().flex_col().w(px(self.0)).child(table("t", &self.1, 1., &Theme::of(gpui::WindowAppearance::Light)))
        }
    }

    /// 이 폭에 그린 표에서 줄마다의 칸.
    fn drawn(cx: &mut gpui::TestAppContext, width: f32, words: &[&[&str]]) -> Vec<Vec<gpui::Bounds<gpui::Pixels>>> {
        let sheet = Sheet(width, rows(words));
        let (_, cx) = cx.add_window_view(|_, _| sheet);
        let cell = |cx: &mut gpui::VisualTestContext, at: usize, column: usize| cx.debug_bounds(format!("t/{at}/{column}").leak()).unwrap();
        (0..words.len()).map(|at| (0..words[at].len()).map(|column| cell(cx, at, column)).collect()).collect()
    }

    #[gpui::test]
    fn keeps_short_words_whole_and_never_cuts_a_table(cx: &mut gpui::TestAppContext) {
        cx.update(pick::init);
        const URL: &str = "https://nodejs.org/en/blog/release/v26.15.1";
        const LONG: &str = "가장 최근에 나온 안정 버전이고 내년 봄까지 고쳐 준다";
        let four: &[&[&str]] = &[&["항목", "버전", "출시일", "주소"], &["Node.js 최신 LTS (Lithium)", "26.15.1", "2026-12-17", URL]];
        let five: &[&[&str]] = &[&["이름", "버전", "출시일", "종료일", "주소"], &[LONG, "26.15.1", "2026-12-17", "2027-04-30", URL]];
        let names: &[&[&str]] = &[&["이름", "앞", "뒤"], &["macOS", LONG, LONG]];
        let flags: &[&[&str]] = &[&["a", "b"], &["1", "2"]];
        // 글, 보고 칸, 옆 판, 질문 카드의 폭. whole: 끊기지 않아야 하는 [자리, 폭]. 폭은 macOS에서 잰 글자의 폭이다.
        let cases: [(&[&[&str]], &[f32], &[(usize, f32)]); 4] = [
            (four, &[705., 550., 396.], &[(1, 47.), (2, 73.)]),
            (five, &[705., 550.], &[(1, 47.), (2, 73.), (3, 73.)]),
            (names, &[705., 550., 396., 290.], &[(0, 44.)]),
            (flags, &[705., 290.], &[]),
        ];
        for (words, widths, whole) in cases {
            for width in widths.iter().chain(&[290., 200.]) {
                let cells = drawn(cx, *width, words);
                for row in &cells {
                    assert!((row.last().unwrap().right() - px(width - 1.)).abs() < px(1.), "{width}: {row:?}");
                    assert!(row.iter().zip(&cells[0]).all(|(a, b)| a.left() == b.left() && a.size.width == b.size.width), "{width}: {row:?}");
                }
                for (column, text) in whole.iter().filter(|_| widths.contains(width)) {
                    assert!(cells[1][*column].size.width >= px(text + 24.), "{width}: {column} {:?}", cells[1]);
                }
            }
        }
    }
}
