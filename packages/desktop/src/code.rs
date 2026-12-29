//! 맡긴 일이 바꾼 코드: 왼쪽에 바뀐 파일, 오른쪽에 고른 파일의 바뀐 줄. 지도가 있던 자리에 뜬다.

use std::ops::Range;

use gpui::{
    AnyElement, Context, Div, FontWeight, ListHorizontalSizingBehavior, Pixels, Point, SharedString, Stateful, div, prelude::*, px, uniform_list,
};

use crate::{
    app::Desk,
    parts::{CODE, FOLDER, MINUS, PLUS, RENAME, button, icon, plain},
    scene::{Changed, Changes, Command, How, Line, LineKind, Tone},
    theme::{MONO, Theme, mix},
};

const FILES: f32 = 264.;
const ROW: f32 = 20.;
const GUTTER: f32 = 112.;

/// 더하고 뺀 줄 수. 없는 쪽은 적지 않는다.
fn counts(added: usize, removed: usize, theme: &Theme) -> Div {
    let count = |sign: &str, n: usize, tone| (n > 0).then(|| div().text_color(theme.tone(tone)).child(format!("{sign}{n}")));
    div().flex().flex_none().gap(px(5.)).text_size(px(12.)).children(count("+", added, Tone::Done)).children(count("−", removed, Tone::Failed))
}

impl Desk {
    pub fn changed(&mut self, changes: Option<Changes>, cx: &mut Context<Self>) {
        let path = |changes: &Option<Changes>| changes.as_ref().map(|changes| changes.shown.path.clone());
        if path(&changes) != path(&self.changes) {
            self.code_scroll.0.borrow().base_handle.set_offset(Point::default());
        }
        self.reading &= changes.is_some();
        self.changes = changes;
        cx.notify();
    }

    /// 지도와 바뀐 코드 사이를 오간다.
    pub fn read_code(&mut self, cx: &mut Context<Self>) {
        self.reading = !self.reading && self.changes.is_some();
        cx.notify();
    }

    pub fn code_button(&self, theme: &Theme, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        let changes = self.changes.as_ref()?;
        let files = changes.files.len();
        Some(
            button("changes", theme)
                .when(self.reading, |this| this.border_color(theme.ink))
                .child(icon(CODE, 15., 2., theme.muted))
                .child(format!("{files} {} changed", if files == 1 { "file" } else { "files" }))
                .child(counts(changes.added, changes.removed, theme))
                .on_click(cx.listener(|this, _, _, cx| this.read_code(cx))),
        )
    }

    /// below: 아래쪽 칸에 가린 높이. right: 오른쪽 판에 가린 폭.
    pub fn code(&self, changes: &Changes, [right, below]: [f32; 2], theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
        let theme = *theme;
        let shown = &changes.shown;
        let files = uniform_list("files", changes.files.len(), cx.processor(move |this, range: Range<usize>, _, cx| {
            let Some(changes) = &this.changes else { return vec![] };
            range.filter_map(|i| changes.files.get(i)).map(|file| this.file(file, file.path == changes.shown.path, &theme, cx)).collect::<Vec<_>>()
        }));
        // 가장 긴 줄에 폭을 맞춰야 옆으로 끝까지 밀 수 있다.
        let longest = shown.lines.iter().enumerate().max_by_key(|(_, line)| line.text.chars().count()).map(|(i, _)| i);
        let lines = uniform_list("lines", shown.lines.len(), cx.processor(move |this, range: Range<usize>, _, _| {
            let Some(changes) = &this.changes else { return vec![] };
            let slid = this.code_scroll.0.borrow().base_handle.offset().x;
            range.filter_map(|i| changes.shown.lines.get(i)).map(|line| row(line, slid, &theme)).collect::<Vec<_>>()
        }))
        .with_width_from_item(longest)
        .with_horizontal_sizing_behavior(ListHorizontalSizingBehavior::Unconstrained)
        .track_scroll(&self.code_scroll)
        .flex_1()
        .min_h_0()
        .pb(px(below));
        let from = changes.files.iter().find(|file| file.path == shown.path).and_then(|file| file.from.clone());
        let place = std::path::Path::new(changes.root.as_ref()).join(shown.path.as_ref());
        let name = div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(8.))
            .h(px(40.))
            .pl(px(16.))
            .pr(px(8.))
            .border_b_1()
            .border_color(theme.line)
            .child(div().min_w_0().truncate().font_family(MONO).text_size(px(12.)).child(shown.path.clone()))
            .children(from.map(|from| div().min_w_0().truncate().text_size(px(12.)).text_color(theme.muted).child(format!("was {from}"))))
            .child(div().flex_1())
            .when(place.exists(), |this| {
                this.child(plain("reveal", FOLDER, &theme).tooltip(|_, cx| crate::app::Hint::view("Show in the folder", cx)).on_click(move |_, _, cx| cx.reveal_path(&place)))
            });
        div()
            .absolute()
            .inset_0()
            .flex()
            .pr(px(right))
            .border_t_1()
            .border_color(theme.line)
            .bg(theme.panel)
            .child(div().flex_none().w(px(FILES)).h_full().p(px(8.)).pb(px(below)).border_r_1().border_color(theme.line).bg(theme.bg).child(files.size_full()))
            .child(
                div().flex().flex_col().flex_1().min_w_0().h_full().child(name).children(shown.note.clone().map(|note| div().flex_none().px(px(16.)).py(px(10.)).text_size(px(13.)).text_color(theme.muted).child(note))).child(lines),
            )
            .into_any_element()
    }

    fn file(&self, file: &Changed, on: bool, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let (path, color) = match file.how {
            How::Added => (PLUS, theme.tone(Tone::Done)),
            How::Deleted => (MINUS, theme.tone(Tone::Failed)),
            How::Renamed => (RENAME, theme.muted),
            How::Changed => (CODE, theme.muted),
        };
        let hover = theme.sunken;
        let chosen = file.path.clone();
        div()
            .id(SharedString::from(format!("file/{}", file.path)))
            .flex()
            .items_center()
            .gap(px(8.))
            .w_full()
            .h(px(30.))
            .px(px(8.))
            .rounded(px(7.))
            .cursor_pointer()
            .text_size(px(13.))
            .map(|this| if on { this.bg(mix(theme.ink, 0.07, theme.bg)).font_weight(FontWeight::MEDIUM) } else { this.hover(move |style| style.bg(hover)) })
            .child(icon(path, 13., 2.2, color))
            .child(
                div()
                    .flex()
                    .flex_1()
                    .min_w_0()
                    .gap(px(6.))
                    .child(div().flex_none().max_w(px(170.)).truncate().when(file.how == How::Deleted, |this| this.line_through()).child(file.name.clone()))
                    .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(theme.faint).font_weight(FontWeight::NORMAL).child(file.dir.clone())),
            )
            .child(counts(file.added, file.removed, theme))
            .on_click(cx.listener(move |this, _, _, _| this.send(Command::Read { path: chosen.clone() })))
    }
}

/// slid: 옆으로 민 만큼(왼쪽이 음수). 줄 번호는 밀려 나가지 않고 제자리에 남는다.
fn row(line: &Line, slid: Pixels, theme: &Theme) -> Div {
    let number = |n: Option<usize>| div().flex_none().w(px(44.)).pr(px(8.)).text_right().text_color(theme.faint).children(n.map(|n| n.to_string()));
    let (sign, color, bg) = match line.kind {
        LineKind::Added => ("+", theme.tone(Tone::Done), mix(theme.tone(Tone::Done), 0.11, theme.panel)),
        LineKind::Removed => ("−", theme.tone(Tone::Failed), mix(theme.tone(Tone::Failed), 0.11, theme.panel)),
        LineKind::Same => ("", theme.muted, theme.panel),
        LineKind::Gap => ("⋯", theme.muted, theme.sunken),
    };
    let gutter = div()
        .absolute()
        .top(px(0.))
        .left(-slid)
        .flex()
        .w(px(GUTTER))
        .h_full()
        .bg(bg)
        .child(number(line.old))
        .child(number(line.now))
        .child(div().w(px(18.)).text_center().text_color(color).child(sign));
    div()
        .relative()
        .min_w_full()
        .h(px(ROW))
        .pl(px(GUTTER))
        .pr(px(24.))
        .bg(bg)
        .font_family(MONO)
        .text_size(px(12.))
        .line_height(px(ROW))
        .whitespace_nowrap()
        .when(line.kind == LineKind::Gap, |this| this.text_color(theme.muted))
        .child(line.text.clone())
        .child(gutter)
}
