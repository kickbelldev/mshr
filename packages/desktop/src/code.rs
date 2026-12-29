//! 맡긴 일이 바꾼 코드: 왼쪽에 폴더별로 바뀐 파일, 오른쪽에 모든 파일의 전과 후(diff.rs). 코드 탭에 보인다.

use std::sync::Arc;

use gpui::{AnyElement, ClickEvent, Context, Div, FontWeight, SharedString, Stateful, Svg, Window, deferred, div, prelude::*, px};

use crate::{
    app::{Desk, Hint},
    parts::{CHEVRON, DOWN, MINUS, PLUS, RENAME, SPLIT, UNIFIED, UP, chip, dropdown, icon, menu_item, menu_rule, plain, resting},
    scene::{Changed, Changes, Command, How, Sheet, Tone},
    tabs::Tab,
    theme::Theme,
};

const FILES: f32 = 236.;
/// 코드가 놓인 판의 모서리
pub const PANEL: f32 = 13.;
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
        if changes.is_none() && self.tab == Tab::Code {
            self.tab = Tab::Map;
        }
        self.changes = changes;
        cx.notify();
    }

    pub fn put_sheet(&mut self, sheet: Arc<Sheet>, cx: &mut Context<Self>) {
        self.look.put(sheet);
        cx.notify();
    }

    /// 다음(1) 또는 이전(-1) 바뀐 곳으로. 파일이 끝나면 다음 파일로 이어진다.
    pub fn step(&mut self, step: isize, cx: &mut Context<Self>) {
        let Some(changes) = self.changes.as_ref().filter(|_| self.tab == Tab::Code) else { return };
        self.look.step(changes, step);
        cx.notify();
    }

    pub fn fold_file(&mut self, file: &Changed, cx: &mut Context<Self>) {
        let Some(changes) = &self.changes else { return };
        self.look.toggle(changes, file);
        // 많이 바뀐 파일은 펼칠 때 읽는다.
        if file.large && !self.look.shut(file) {
            self.send(Command::Unfold { path: file.path.clone() });
        }
        cx.notify();
    }

    /// dock: 리드에게 말하는 칸. 코드를 가리지 않게 아래에 붙인다.
    pub fn code(&self, changes: &Changes, dock: Option<AnyElement>, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        // 어느 파일을 보고 있는지는 그림을 놓은 뒤에 안다.
        let diff = self.diff(changes, theme, window, cx);
        let here = self.look.here();
        let mut files = div().id("files").flex().flex_col().flex_1().min_h_0().overflow_y_scroll().px(px(8.)).pb(px(12.));
        let mut dir = None;
        for file in self.look.files(changes) {
            if dir != Some(&file.dir) {
                files = files.child(div().flex_none().truncate().px(px(8.)).pt(px(if dir.is_some() { 12. } else { 2. })).pb(px(3.)).text_size(px(12.)).text_color(theme.faint).child(if file.dir.is_empty() { "/".into() } else { file.dir.clone() }));
                dir = Some(&file.dir);
            }
            files = files.child(self.file(file, file.path == here, theme, cx));
        }
        div()
            .size_full()
            .flex()
            .child(div().flex().flex_col().flex_none().w(px(FILES)).h_full().pl(px(6.)).child(self.steps(changes, theme, cx)).children(self.unknown(theme)).child(files))
            .child(
                div().flex_1().min_w_0().h_full().pr(px(12.)).pb(px(12.)).child(
                    div().flex().flex_col().size_full().rounded(px(PANEL + 1.)).border_1().border_color(theme.line).bg(theme.panel).shadow(resting(false)).child(diff).children(dock),
                ),
            )
            .into_any_element()
    }

    /// 한 태스크가 고친 코드만 보거나(None이면 모두), 그 가운데 한 파일로 간다.
    pub fn code_of(&mut self, task: Option<SharedString>, path: Option<&SharedString>, cx: &mut Context<Self>) {
        let Some(changes) = &self.changes else { return };
        self.look.choose(changes, task);
        self.show_tab(Tab::Code, cx);
        if let Some(path) = path {
            self.see_file(path, cx);
        }
    }

    /// 이 파일로 간다. 접어 둔 파일이면 펼쳐서 보인다.
    fn see_file(&mut self, path: &SharedString, cx: &mut Context<Self>) {
        let Some(file) = self.changes.as_ref().and_then(|changes| changes.files.iter().find(|file| file.path == *path)).cloned() else { return };
        if self.look.shut(&file) {
            self.fold_file(&file, cx);
        }
        self.look.go(&file.path);
        cx.notify();
    }

    /// 어느 태스크가 고친 코드를 볼지 고르는 단추. 태스크로 나눌 수 없으면 없다.
    fn tasks(&self, changes: &Changes, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        if changes.tasks.is_empty() {
            return None;
        }
        let only = self.look.only.as_ref();
        let chosen = only.and_then(|only| changes.tasks.iter().find(|task| task.id == *only));
        let toggle = chip("by-task", theme)
            .max_w_full()
            .h(px(28.))
            .px(px(8.))
            .gap(px(3.))
            .font_weight(FontWeight::SEMIBOLD)
            .child(div().min_w_0().truncate().child(chosen.map_or(say!("All tasks").into(), |task| task.title.clone())))
            .child(icon(CHEVRON, 14., 2., theme.muted))
            // 펼쳐져 있으면 목록 밖을 누른 것이라 접힌다. 여기서 또 받으면 다시 펼쳐진다.
            .when(!self.look.choosing, |this| {
                this.on_click(cx.listener(|this, _, _, cx| {
                    this.look.choosing = true;
                    cx.notify();
                }))
            });
        let choose = |id: Option<SharedString>| cx.listener(move |this: &mut Self, _: &ClickEvent, _: &mut Window, cx: &mut Context<Self>| this.code_of(id.clone(), None, cx));
        let menu = self.look.choosing.then(|| {
            let line = |id: Option<SharedString>, title: SharedString, added, removed| {
                let on = only == id.as_ref();
                menu_item(SharedString::from(format!("only/{}", id.as_deref().unwrap_or("*"))), theme)
                    .child(div().flex_1().min_w_0().truncate().when(on, |this| this.font_weight(FontWeight::SEMIBOLD)).child(title))
                    .child(counts(added, removed, theme))
                    .on_click(choose(id))
            };
            let known = changes.tasks.iter().map(|task| line(Some(task.id.clone()), task.title.clone(), task.added, task.removed));
            dropdown("tasks", theme)
                .w(px(340.))
                .max_h(px(420.))
                .overflow_y_scroll()
                .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                    this.look.choosing = false;
                    cx.notify();
                }))
                .child(line(None, say!("All tasks").into(), changes.added, changes.removed))
                .child(menu_rule(theme))
                .children(known)
        });
        Some(div().relative().min_w_0().child(toggle).children(menu.map(deferred)))
    }

    /// 어느 태스크가 고쳤는지 모르는 것만 볼 때, 왜 모르는지.
    fn unknown(&self, theme: &Theme) -> Option<Div> {
        self.look.only.as_ref().filter(|only| only.is_empty())?;
        Some(div().flex_none().px(px(16.)).pb(px(8.)).text_size(px(12.)).line_height(px(17.)).text_color(theme.muted).child(say!("A command, the lead or you changed these.")))
    }

    /// 어느 태스크의 코드를 볼지, 바뀐 곳을 오가는 단추와, 나란히 볼지 고르는 단추.
    fn steps(&self, changes: &Changes, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let (count, at) = self.look.count(changes);
        let label = match at {
            Some(at) => say!("{at} of {n} changes", at = at + 1, n = count),
            None if count == 1 => say!("{n} change", n = count),
            None => say!("{n} changes", n = count),
        };
        let label = div().min_w_0().truncate().text_size(px(12.)).text_color(theme.faint).child(label);
        let tasks = self.tasks(changes, theme, cx);
        // 고를 태스크가 있으면 자리가 좁아, 바뀐 곳을 찾아다닐 때만 몇 번째인지 아래에 적는다.
        let (first, below) = match tasks {
            Some(tasks) => (tasks, at.map(|_| label)),
            None => (div().min_w_0().pl(px(8.)).child(label), None),
        };
        // 누르면 뜨던 설명도 바뀌게 id를 따로 둔다.
        let (id, path, hint) = if self.look.split { ("one", UNIFIED, say!("Show in one column")) } else { ("two", SPLIT, say!("Show side by side")) };
        let bar = div()
            .flex()
            .items_center()
            .h(px(36.))
            .child(first)
            .child(div().flex_1())
            .child(plain("previous", UP, theme).tooltip(|_, cx| Hint::view(say!("Previous change (Shift F7)"), cx)).on_click(cx.listener(|this, _, _, cx| this.step(-1, cx))))
            .child(plain("next", DOWN, theme).tooltip(|_, cx| Hint::view(say!("Next change (F7)"), cx)).on_click(cx.listener(|this, _, _, cx| this.step(1, cx))))
            .when(self.look.wide, |this| {
                this.child(plain(id, path, theme).tooltip(move |_, cx| Hint::view(hint, cx)).on_click(cx.listener(|this, _, _, cx| {
                    this.look.split = !this.look.split;
                    cx.notify();
                })))
            });
        div().flex().flex_col().flex_none().px(px(8.)).pb(px(4.)).child(bar).children(below.map(|below| below.px(px(8.)).pb(px(4.))))
    }

    fn file(&self, file: &Changed, on: bool, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let hover = theme.tint(0.035, theme.bg);
        let path = file.path.clone();
        div()
            .id(SharedString::from(format!("file/{}", file.path)))
            .flex()
            .flex_none()
            .items_center()
            .gap(px(8.))
            .h(px(30.))
            .px(px(8.))
            .rounded(px(8.))
            .cursor_pointer()
            .text_size(px(13.))
            .map(|this| if on { this.bg(theme.tint(0.065, theme.bg)).font_weight(FontWeight::MEDIUM) } else { this.hover(move |style| style.bg(hover)) })
            .child(div().flex_1().min_w_0().flex().items_center().gap(px(6.)).child(div().min_w_0().truncate().when(file.how == How::Deleted, |this| this.line_through()).child(file.name.clone())).children(how(file.how, theme)))
            .child(counts(file.added, file.removed, theme))
            .on_click(cx.listener(move |this, _, _, cx| this.see_file(&path, cx)))
    }
}
