//! 맡긴 일이 바꾼 코드: 왼쪽에 폴더별로 바뀐 파일, 오른쪽에 모든 파일의 전과 후(diff.rs). 지도가 있던 자리에 뜬다.

use std::sync::Arc;

use gpui::{AnyElement, Context, Div, FontWeight, SharedString, Stateful, Svg, Window, div, prelude::*, px};

use crate::{
    app::{Desk, Hint},
    parts::{CODE, DOWN, MINUS, PLUS, RENAME, SPLIT, UNIFIED, UP, button, icon, plain},
    scene::{Changed, Changes, Command, How, Sheet, Tone},
    theme::{Theme, mix},
};

const FILES: f32 = 264.;
/// 이보다 좁으면 전과 후를 한 줄로 늘어놓는다. 나란히 놓으면 한 줄에 몇 글자 보이지 않는다.
pub const SPLIT_FROM: f32 = FILES + 600.;

/// 더하고 뺀 줄 수. 없는 쪽은 적지 않는다.
pub fn counts(added: usize, removed: usize, theme: &Theme) -> Div {
    let count = |sign: &str, n: usize, tone| (n > 0).then(|| div().text_color(theme.tone(tone)).child(format!("{sign}{n}")));
    div().flex().flex_none().gap(px(5.)).text_size(px(12.)).children(count("+", added, Tone::Done)).children(count("−", removed, Tone::Failed))
}

/// 파일을 더했는지, 지웠는지, 옮겼는지. 고치기만 했으면 없다.
pub fn how(how: How, theme: &Theme) -> Option<Svg> {
    let (path, color) = match how {
        How::Added => (PLUS, theme.tone(Tone::Done)),
        How::Deleted => (MINUS, theme.tone(Tone::Failed)),
        How::Renamed => (RENAME, theme.muted),
        How::Changed => return None,
    };
    Some(icon(path, 13., 2.2, color))
}

impl Desk {
    pub fn changed(&mut self, changes: Option<Changes>, cx: &mut Context<Self>) {
        match &changes {
            Some(changes) => self.look.keep(changes),
            None => self.look.reset(),
        }
        self.reading &= changes.is_some();
        self.changes = changes;
        cx.notify();
    }

    pub fn put_sheet(&mut self, sheet: Arc<Sheet>, cx: &mut Context<Self>) {
        self.look.put(sheet);
        cx.notify();
    }

    /// 다음(1) 또는 이전(-1) 바뀐 곳으로. 파일이 끝나면 다음 파일로 이어진다.
    pub fn step(&mut self, step: isize, cx: &mut Context<Self>) {
        let Some(changes) = self.changes.as_ref().filter(|_| self.reading) else { return };
        self.look.step(changes, step);
        cx.notify();
    }

    pub fn fold_file(&mut self, file: &Changed, cx: &mut Context<Self>) {
        let Some(changes) = &self.changes else { return };
        self.look.toggle(changes, file);
        // 많이 바뀐 파일은 펼칠 때 읽는다.
        if file.large && !self.look.shut(file) {
            self.send(Command::Read { path: file.path.clone() });
        }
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

    /// right: 오른쪽 판에 가린 폭. dock: 리드에게 말하는 칸. 코드를 가리지 않게 아래에 붙인다.
    pub fn code(&self, changes: &Changes, right: f32, dock: Option<AnyElement>, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        // 어느 파일을 보고 있는지는 그림을 놓은 뒤에 안다.
        let diff = self.diff(changes, theme, window, cx);
        let here = self.look.here();
        let mut files = div().id("files").flex().flex_col().flex_1().min_h_0().overflow_y_scroll().px(px(8.)).pb(px(12.));
        let mut dir = None;
        for file in &changes.files {
            if dir != Some(&file.dir) {
                files = files.child(div().flex_none().truncate().px(px(8.)).pt(px(if dir.is_some() { 12. } else { 2. })).pb(px(3.)).text_size(px(12.)).text_color(theme.faint).child(if file.dir.is_empty() { "/".into() } else { file.dir.clone() }));
                dir = Some(&file.dir);
            }
            files = files.child(self.file(file, file.path == here, theme, cx));
        }
        div()
            .absolute()
            .inset_0()
            .flex()
            .pr(px(right))
            .border_t_1()
            .border_color(theme.line)
            .bg(theme.panel)
            .child(div().flex().flex_col().flex_none().w(px(FILES)).h_full().border_r_1().border_color(theme.line).bg(theme.bg).child(self.steps(changes, theme, cx)).child(files))
            .child(div().flex().flex_col().flex_1().min_w_0().h_full().child(diff).children(dock))
            .into_any_element()
    }

    /// 바뀐 곳을 오가는 단추와, 나란히 볼지 고르는 단추.
    fn steps(&self, changes: &Changes, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let (count, at) = self.look.count(changes);
        let label = match at {
            Some(at) => format!("{} of {count} changes", at + 1),
            None => format!("{count} {}", if count == 1 { "change" } else { "changes" }),
        };
        // 누르면 뜨던 설명도 바뀌게 id를 따로 둔다.
        let (id, path, hint) = if self.look.split { ("one", UNIFIED, "Show in one column") } else { ("two", SPLIT, "Show side by side") };
        div()
            .flex()
            .flex_none()
            .items_center()
            .h(px(44.))
            .pl(px(16.))
            .pr(px(8.))
            .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(theme.muted).child(label))
            .child(plain("previous", UP, theme).tooltip(|_, cx| Hint::view("Previous change (Shift F7)", cx)).on_click(cx.listener(|this, _, _, cx| this.step(-1, cx))))
            .child(plain("next", DOWN, theme).tooltip(|_, cx| Hint::view("Next change (F7)", cx)).on_click(cx.listener(|this, _, _, cx| this.step(1, cx))))
            .when(self.look.wide, |this| {
                this.child(plain(id, path, theme).tooltip(move |_, cx| Hint::view(hint, cx)).on_click(cx.listener(|this, _, _, cx| {
                    this.look.split = !this.look.split;
                    cx.notify();
                })))
            })
    }

    fn file(&self, file: &Changed, on: bool, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let hover = theme.sunken;
        let chosen = file.clone();
        div()
            .id(SharedString::from(format!("file/{}", file.path)))
            .flex()
            .flex_none()
            .items_center()
            .gap(px(8.))
            .h(px(28.))
            .px(px(8.))
            .rounded(px(7.))
            .cursor_pointer()
            .text_size(px(13.))
            .map(|this| if on { this.bg(mix(theme.ink, 0.07, theme.bg)).font_weight(FontWeight::MEDIUM) } else { this.hover(move |style| style.bg(hover)) })
            .child(div().flex_1().min_w_0().flex().items_center().gap(px(6.)).child(div().min_w_0().truncate().when(file.how == How::Deleted, |this| this.line_through()).child(file.name.clone())).children(how(file.how, theme)))
            .child(counts(file.added, file.removed, theme))
            .on_click(cx.listener(move |this, _, _, cx| {
                // 접어 둔 파일을 목록에서 고르면 펼쳐서 보인다.
                if this.look.shut(&chosen) {
                    this.fold_file(&chosen, cx);
                }
                this.look.go(&chosen.path);
                cx.notify();
            }))
    }
}
