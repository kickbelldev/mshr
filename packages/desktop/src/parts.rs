//! 여러 화면이 같이 쓰는 조각: 아이콘, 상태 타일, 작업 한 줄, 서식 있는 글.

use std::{cell::RefCell, collections::HashMap, sync::Arc, time::Duration};

use gpui::{
    AnyElement, App, Div, ElementId, FontWeight, HighlightStyle, Image, ImageFormat, InteractiveText, Rgba, SharedString, Stateful, StyledText,
    TimedTransformation, Transformation, UnderlineStyle, Window, div, img, percentage, prelude::*, px, svg,
};

use crate::{
    scene::{Block, BlockKind, Mark, Row, Tone},
    theme::{MONO, Theme, loud},
};

/// 지도 화면의 선 아이콘(packages/ui/app/icons.tsx). 다리가 경로를 그대로 보낸다.
pub fn icon(path: &str, size: f32, stroke: f32, color: Rgba) -> gpui::Svg {
    let data = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="{stroke}" stroke-linecap="round" stroke-linejoin="round"><path d="{path}"/></svg>"#
    );
    svg().data(data.as_bytes()).size(px(size)).flex_none().text_color(color)
}

/// 앱이 직접 쓰는 아이콘. 나머지는 다리가 보낸다.
pub const REFRESH: &str = "M20 10a8 8 0 1 0-2 8M20 4v6h-6";
pub const CLOSE: &str = "M6 6l12 12M18 6 6 18";
pub const PLUS: &str = "M12 5v14M5 12h14";
pub const FOLDER: &str = "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z";
pub const CHEVRON: &str = "m7 10 5 5 5-5";
pub const STAR: &str = "m12 4 2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8z";

/// 실행하는 쪽의 로고. 같은 그림을 매번 다시 풀지 않게 한 번 만든 것을 둔다.
pub fn logo(source: &SharedString, size: f32) -> gpui::Img {
    img(drawn(source)).size(px(size)).flex_none()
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

/// 상태 그림. 일하는 중이면 돈다. 도는 그림은 화면을 다시 그리지 않고 움직인다.
pub fn status(row: &Row, size: f32, color: Rgba) -> gpui::Svg {
    let drawn = icon(&row.icon, size, 2.2, color);
    if &*row.look != "working" {
        return drawn;
    }
    drawn.with_timed_transformation(
        TimedTransformation::rotation(Duration::from_millis(1600), Transformation::default()).to(Transformation::rotate(percentage(1.))).with_max_fps(30.),
    )
}

pub fn heading(text: impl Into<SharedString>, count: Option<usize>, theme: &Theme) -> Div {
    div()
        .flex()
        .gap(px(6.))
        .text_size(px(12.8))
        .font_weight(FontWeight::SEMIBOLD)
        .child(text.into())
        .children(count.map(|n| div().text_color(theme.muted).font_weight(FontWeight::NORMAL).child(n.to_string())))
}

/// 누르면 그 작업을 고르는 한 줄.
pub fn row(id: impl Into<ElementId>, row: &Row, under: Option<SharedString>, theme: &Theme) -> Stateful<Div> {
    let (tile, color) = theme.tile(row.tone, &row.look);
    let hover = theme.sunken;
    div()
        .id(id)
        .flex()
        .items_center()
        .gap(px(10.))
        .cursor_pointer()
        .hover(move |style| style.bg(hover))
        .child(div().flex().flex_none().items_center().justify_center().size(px(28.)).rounded(px(8.)).bg(tile).child(status(row, 16., color)))
        .child(
            div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w_0()
                .gap(px(1.))
                .child(div().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).line_clamp(2).child(row.title.clone()))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .text_size(px(12.))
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
        .when(loud(row.tone), |this| this.text_color(theme.tone_text(row.tone)).font_weight(FontWeight::SEMIBOLD))
}

pub fn button(id: impl Into<ElementId>, theme: &Theme) -> Stateful<Div> {
    let hover = theme.muted;
    div()
        .id(id)
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .gap(px(6.))
        .h(px(30.))
        .min_w(px(30.))
        .px(px(12.))
        .rounded(px(6.))
        .border_1()
        .border_color(theme.line_strong)
        .bg(theme.panel)
        .text_size(px(12.8))
        .cursor_pointer()
        .hover(move |style| style.border_color(hover))
}

pub fn chip(text: SharedString, tone: Option<Tone>, theme: &Theme) -> Div {
    let chip = div().text_size(px(12.)).text_color(theme.muted).child(text);
    match tone {
        Some(tone) if loud(tone) || tone == Tone::Done => chip
            .px(px(7.))
            .rounded(px(5.))
            .bg(crate::theme::mix(theme.tone(tone), 0.12, theme.panel))
            .text_color(theme.tone_text(tone))
            .font_weight(FontWeight::SEMIBOLD),
        _ => chip,
    }
}

/// 서식 있는 글. id는 링크를 누를 수 있게 하려고 받는다.
pub fn blocks(id: impl Into<SharedString>, blocks: &[Block], theme: &Theme) -> Div {
    let id = id.into();
    let mut column = div().flex().flex_col().min_w_0().gap(px(6.));
    for (index, block) in blocks.iter().enumerate() {
        let text = runs(format!("{id}/{index}").into(), block, theme);
        column = column.child(match block.kind {
            BlockKind::Text => div().child(text),
            BlockKind::Heading => div().font_weight(FontWeight::BOLD).child(text),
            BlockKind::Quote => div().pl(px(10.)).border_l_2().border_color(theme.line_strong).text_color(theme.muted).child(text),
            BlockKind::Code => div().p(px(8.)).rounded(px(6.)).bg(theme.sunken).font_family(MONO).text_size(px(11.5)).line_height(px(17.)).child(text),
            BlockKind::Item => div()
                .flex()
                .gap(px(7.))
                .pl(px(block.depth as f32 * 14.))
                .child(div().flex_none().text_color(theme.muted).child(block.mark.clone().unwrap_or_default()))
                .child(div().flex_1().min_w_0().child(text)),
        });
    }
    column
}

fn runs(id: SharedString, block: &Block, theme: &Theme) -> AnyElement {
    let mut text = String::new();
    let mut highlights = vec![];
    let (mut ranges, mut links) = (vec![], vec![]);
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
            ranges.push(range.clone());
            links.push(link.clone());
        }
        if style != HighlightStyle::default() && !range.is_empty() {
            highlights.push((range, style));
        }
    }
    let styled = StyledText::new(text).with_highlights(highlights);
    if links.is_empty() {
        return styled.into_any_element();
    }
    InteractiveText::new(id, styled).on_click(ranges, move |index, _: &mut Window, cx: &mut App| cx.open_url(&links[index])).into_any_element()
}

