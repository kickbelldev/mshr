//! 맡긴 일이 바꾼 코드: 왼쪽에 바뀐 파일, 오른쪽에 고른 파일의 전과 후(diff.rs). 지도가 있던 자리에 뜬다.

use std::ops::Range;

use gpui::{
    AnyElement, Context, Div, FontWeight, SharedString, Stateful, Window, div, prelude::*, px, uniform_list,
};

use crate::{
    app::{Desk, Hint},
    parts::{CODE, DOWN, FOLDER, MINUS, PLUS, RENAME, SPLIT, UNIFIED, UP, button, icon, plain},
    scene::{Changed, Changes, Command, How, Shown, Tone},
    theme::{MONO, Theme, mix},
};

const FILES: f32 = 264.;
/// 이보다 좁으면 전과 후를 한 줄로 늘어놓는다. 나란히 놓으면 한 줄에 몇 글자 보이지 않는다.
pub const SPLIT_FROM: f32 = FILES + 600.;

/// 더하고 뺀 줄 수. 없는 쪽은 적지 않는다.
fn counts(added: usize, removed: usize, theme: &Theme) -> Div {
    let count = |sign: &str, n: usize, tone| (n > 0).then(|| div().text_color(theme.tone(tone)).child(format!("{sign}{n}")));
    div().flex().flex_none().gap(px(5.)).text_size(px(12.)).children(count("+", added, Tone::Done)).children(count("−", removed, Tone::Failed))
}

/// 왼쪽 목록의 한 줄. 바뀐 저장소가 여럿이면 저장소가 바뀌는 자리에 이름이 들어간다.
enum Line<'a> {
    Repo(&'a SharedString),
    File(&'a Changed),
}

fn lines(files: &[Changed]) -> Vec<Line<'_>> {
    let mut last = None;
    files.iter().flat_map(|file| {
        let repo = file.repo.as_ref().filter(|repo| last.replace(*repo) != Some(*repo));
        repo.map(Line::Repo).into_iter().chain([Line::File(file)])
    }).collect()
}

fn repo(name: &SharedString, theme: &Theme) -> AnyElement {
    div()
        .flex()
        .items_end()
        .h(px(30.))
        .px(px(8.))
        .pb(px(5.))
        .text_size(px(12.))
        .line_height(px(17.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(theme.muted)
        .child(div().min_w_0().truncate().child(name.clone()))
        .into_any_element()
}

impl Desk {
    pub fn changed(&mut self, changes: Option<Changes>, cx: &mut Context<Self>) {
        let path = |changes: &Option<Changes>| changes.as_ref().map(|changes| changes.shown.at.clone());
        let count = changes.as_ref().map_or(0, |changes| changes.shown.changes());
        if path(&changes) != path(&self.changes) {
            // 새로 연 파일은 처음 바뀐 곳부터 보인다. 이전 것을 찾아 거슬러 왔으면 마지막 것부터.
            self.look.reset();
            self.look.go(if self.backward { count.checked_sub(1) } else { (count > 0).then_some(0) });
        } else if self.look.spot.is_some_and(|spot| spot >= count) {
            self.look.spot = None;
        }
        if let Some(changes) = &changes {
            self.look.measure(&changes.shown);
        }
        self.backward = false;
        self.reading &= changes.is_some();
        self.changes = changes;
        cx.notify();
    }

    /// 다음(1) 또는 이전(-1) 바뀐 곳으로. 이 파일에 더 없으면 옆 파일로 넘어간다.
    pub fn step(&mut self, step: isize, cx: &mut Context<Self>) {
        let Some(changes) = self.changes.as_ref().filter(|_| self.reading) else { return };
        if let Some(change) = self.look.neighbor(&changes.shown, step) {
            self.look.go(Some(change));
        } else if let Some(file) = changes.files.iter().position(|file| file.at == changes.shown.at).and_then(|i| changes.files.get(i.checked_add_signed(step)?)) {
            self.backward = step < 0;
            self.send(Command::Read { path: file.at.clone() });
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

    /// below: 아래쪽 칸에 가린 높이. right: 오른쪽 판에 가린 폭.
    pub fn code(&self, changes: &Changes, [right, below]: [f32; 2], theme: &Theme, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let theme = *theme;
        let shown = &changes.shown;
        let files = uniform_list("files", lines(&changes.files).len(), cx.processor(move |this, range: Range<usize>, _, cx| {
            let Some(changes) = &this.changes else { return vec![] };
            lines(&changes.files).into_iter().skip(range.start).take(range.len()).map(|line| match line {
                Line::Repo(name) => repo(name, &theme),
                Line::File(file) => this.file(file, file.at == changes.shown.at, &theme, cx).into_any_element(),
            }).collect::<Vec<_>>()
        }));
        let file = changes.files.iter().find(|file| file.at == shown.at);
        let from = file.and_then(|file| file.from.clone());
        let place = std::path::PathBuf::from(shown.at.as_ref());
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
            .children(file.and_then(|file| file.repo.clone()).map(|repo| div().flex_none().text_size(px(12.)).text_color(theme.muted).child(repo)))
            .child(div().min_w_0().truncate().font_family(MONO).text_size(px(12.)).child(shown.path.clone()))
            .children(from.map(|from| div().min_w_0().truncate().text_size(px(12.)).text_color(theme.muted).child(format!("was {from}"))))
            .child(div().flex_1())
            .children(self.steps(shown, &theme, cx))
            .when(place.exists(), |this| {
                this.child(plain("reveal", FOLDER, &theme).tooltip(|_, cx| Hint::view("Show in the folder", cx)).on_click(move |_, _, cx| cx.reveal_path(&place)))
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
                div().flex().flex_col().flex_1().min_w_0().h_full().child(name).children(shown.note.clone().map(|note| div().flex_none().px(px(16.)).py(px(10.)).text_size(px(13.)).text_color(theme.muted).child(note))).child(self.diff(shown, below, &theme, window, cx)),
            )
            .into_any_element()
    }

    /// 바뀐 곳을 오가는 단추와, 나란히 볼지 고르는 단추.
    fn steps(&self, shown: &Shown, theme: &Theme, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let count = shown.changes();
        if count == 0 {
            return vec![];
        }
        let at = match self.look.spot {
            Some(spot) if count > 1 => format!("{} of {count} changes", spot + 1),
            _ => format!("{count} {}", if count == 1 { "change" } else { "changes" }),
        };
        let mut out = vec![
            div().flex_none().text_size(px(12.)).text_color(theme.muted).child(at).into_any_element(),
            div()
                .flex()
                .flex_none()
                .child(plain("previous", UP, theme).tooltip(|_, cx| Hint::view("Previous change (Shift F7)", cx)).on_click(cx.listener(|this, _, _, cx| this.step(-1, cx))))
                .child(plain("next", DOWN, theme).tooltip(|_, cx| Hint::view("Next change (F7)", cx)).on_click(cx.listener(|this, _, _, cx| this.step(1, cx))))
                .into_any_element(),
        ];
        if self.look.wide && !shown.old.is_empty() && !shown.now.is_empty() {
            // 누르면 뜨던 설명도 바뀌게 id를 따로 둔다.
            let (id, path, hint) = if self.look.split { ("one", UNIFIED, "Show in one column") } else { ("two", SPLIT, "Show side by side") };
            out.push(
                plain(id, path, theme)
                    .tooltip(move |_, cx| Hint::view(hint, cx))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.look.split = !this.look.split;
                        cx.notify();
                    }))
                    .into_any_element(),
            );
        }
        out
    }

    fn file(&self, file: &Changed, on: bool, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let (path, color) = match file.how {
            How::Added => (PLUS, theme.tone(Tone::Done)),
            How::Deleted => (MINUS, theme.tone(Tone::Failed)),
            How::Renamed => (RENAME, theme.muted),
            How::Changed => (CODE, theme.muted),
        };
        let hover = theme.sunken;
        let chosen = file.at.clone();
        div()
            .id(SharedString::from(format!("file/{}", file.at)))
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
