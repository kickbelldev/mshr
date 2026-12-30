//! 결과 탭: 왼쪽에 만든 글과 표와 그림, 그 아래에 폴더별로 바뀐 코드. 오른쪽에 고른 결과(page.rs)나 모든 코드의 전과 후(diff.rs).

use std::sync::Arc;

use gpui::{AnyElement, ClickEvent, Context, Div, ElementId, FontWeight, Rgba, SharedString, Stateful, Window, deferred, div, prelude::*, px, relative};

use crate::{
    app::{Desk, Hint},
    parts::{CHEVRON, CODE, DOC, DOWN, FILE, MINUS, NEXT, PENCIL, PICTURE, PLUS, RENAME, SPLIT, TABLE, UNIFIED, UP, chip, dropdown, icon, menu_item, menu_rule, plain, resting},
    scene::{Changed, Changes, Command, How, Kind, Sheet, Tone},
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

/// 결과를 부르는 이름. 종류는 그림이 말하므로 파일 이름의 끝은 뗀다. 앱이 그리지 못하는 것은 그대로 부른다.
pub fn title_of(file: &Changed) -> SharedString {
    let stem = file.name.rsplit_once('.').map_or(file.name.as_ref(), |(stem, _)| stem);
    if matches!(file.kind, Kind::File | Kind::Code) || stem.is_empty() { file.name.clone() } else { stem.to_string().into() }
}

impl Desk {
    pub fn changed(&mut self, changes: Option<Changes>, cx: &mut Context<Self>) {
        match &changes {
            Some(changes) => self.look.keep(changes),
            None => self.look.reset(),
        }
        if changes.is_none() && self.tab == Tab::Results {
            self.tab = Tab::Map;
        }
        self.changes = changes;
        self.turn_to_first();
        cx.notify();
    }

    pub fn put_sheet(&mut self, sheet: Arc<Sheet>, cx: &mut Context<Self>) {
        self.look.put(sheet);
        cx.notify();
    }

    /// 다음(1) 또는 이전(-1) 바뀐 곳으로. 파일이 끝나면 다음 파일로 이어진다.
    pub fn step(&mut self, step: isize, cx: &mut Context<Self>) {
        let Some(changes) = self.changes.as_ref().filter(|_| self.tab == Tab::Results && (self.look.seen.path.is_none() || self.look.seen.parts)) else { return };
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

    /// dock: 리드에게 말하는 칸. 결과를 가리지 않게 아래에 붙인다.
    pub fn results_page(&self, changes: &Changes, width: f32, dock: Option<AnyElement>, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let seen = self.look.seen.path.as_ref().and_then(|path| changes.files.iter().find(|file| file.path == *path));
        let page = match seen {
            Some(file) => self.page(changes, file, width - FILES - 20., theme, window, cx),
            None => self.diff(changes, theme, window, cx),
        };
        let code = changes.files.iter().any(|file| file.kind == Kind::Code);
        let results = self.result_list(changes, theme, cx);
        let list = div()
            .flex()
            .flex_col()
            .flex_none()
            .w(px(FILES))
            .h_full()
            .pl(px(6.))
            // 코드도 있으면 결과가 아무리 많아도 코드의 자리를 남긴다.
            .children(results.map(|results| if code { results.flex_none().max_h(relative(0.5)) } else { results.flex_1() }))
            .when(code && seen_any(changes), |this| this.child(div().flex_none().h(px(1.)).mx(px(16.)).my(px(8.)).bg(theme.line)))
            .when(code, |this| this.child(self.steps(changes, theme, cx)).children(self.unknown(theme)).child(self.code_list(changes, theme, cx)));
        div()
            .size_full()
            .flex()
            .child(list)
            .child(
                div().flex_1().min_w_0().h_full().pr(px(12.)).pb(px(12.)).child(
                    div().flex().flex_col().size_full().rounded(px(PANEL + 1.)).border_1().border_color(theme.line).bg(theme.panel).shadow(resting(false)).child(page).children(dock),
                ),
            )
            .into_any_element()
    }

    /// 만든 글과 표와 그림. 중간 자료는 접어 둔다. 없으면 자리도 없다.
    fn result_list(&self, changes: &Changes, theme: &Theme, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        if !seen_any(changes) {
            return None;
        }
        let (steps, results): (Vec<&Changed>, Vec<&Changed>) = changes.files.iter().filter(|file| file.kind != Kind::Code).partition(|file| file.step);
        // 모두 새로 만든 것이면 그렇다고 적어도 알려 주는 것이 없다.
        let mixed = changes.files.iter().any(|file| file.how != How::Added);
        let line = |file: &Changed, cx: &mut Context<Self>| {
            let twin = changes.files.iter().any(|other| other.path != file.path && other.kind == file.kind && title_of(other) == title_of(file));
            self.result(file, twin, mixed, theme, cx)
        };
        let open = self.look.seen.steps || steps.iter().any(|file| Some(&file.path) == self.look.seen.path.as_ref());
        let hover = theme.tint(0.035, theme.bg);
        let fold = (!steps.is_empty()).then(|| {
            div()
                .id("steps")
                .flex()
                .flex_none()
                .items_center()
                .gap(px(8.))
                .h(px(32.))
                .mt(px(6.))
                .px(px(8.))
                .rounded(px(8.))
                .cursor_pointer()
                .hover(move |style| style.bg(hover))
                .text_size(px(13.))
                .text_color(theme.muted)
                .tooltip(|_, cx| Hint::view(say!("Files the results were made from"), cx))
                .child(icon(if open { CHEVRON } else { NEXT }, 14., 2., theme.faint))
                .child(div().flex_1().child(say!("Working files")))
                .child(div().text_size(px(12.)).text_color(theme.faint).child(steps.len().to_string()))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.look.seen.steps = !open;
                    cx.notify();
                }))
        });
        let results = results.into_iter().map(|file| line(file, cx)).collect::<Vec<_>>();
        let steps = if open { steps.into_iter().map(|file| line(file, cx)).collect() } else { vec![] };
        Some(div().id("results").flex().flex_col().min_h_0().overflow_y_scroll().px(px(8.)).pt(px(2.)).children(results).children(fold).children(steps))
    }

    fn result(&self, file: &Changed, twin: bool, mixed: bool, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let (path, whole) = (file.path.clone(), file.path.clone());
        let on = self.look.seen.path.as_ref() == Some(&file.path);
        line_of(file, on, theme)
            .h(px(34.))
            .tooltip(move |_, cx| Hint::view(whole.clone(), cx))
            .child(icon(sign_of(file.kind), 16., 1.8, if on { theme.ink } else { theme.muted }))
            .child(div().min_w_0().truncate().when(file.how == How::Deleted, |this| this.line_through()).child(title_of(file)))
            .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(theme.faint).when(twin, |this| this.child(if file.dir.is_empty() { "/".into() } else { file.dir.clone() })))
            .when(mixed, |this| this.child(how(SharedString::from(format!("how/{}", file.path)), file.how, theme)))
            .on_click(cx.listener(move |this, _, _, cx| this.see_file(&path, cx)))
    }

    fn code_list(&self, changes: &Changes, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        // 어느 파일을 보고 있는지는 그림을 놓은 뒤에 안다.
        let here = self.look.seen.path.is_none().then(|| self.look.here());
        let mut files = div().id("files").flex().flex_col().flex_1().min_h_0().overflow_y_scroll().px(px(8.)).pb(px(12.));
        let mut dir = None;
        for file in self.look.code(changes) {
            if dir != Some(&file.dir) {
                files = files.child(div().flex_none().truncate().px(px(8.)).pt(px(if dir.is_some() { 12. } else { 2. })).pb(px(3.)).text_size(px(12.)).text_color(theme.faint).child(if file.dir.is_empty() { "/".into() } else { file.dir.clone() }));
                dir = Some(&file.dir);
            }
            files = files.child(self.file(file, Some(&file.path) == here.as_ref(), theme, cx));
        }
        files
    }

    /// 한 태스크가 고친 코드만 보거나(None이면 모두), 그 가운데 한 파일로 간다.
    pub fn code_of(&mut self, task: Option<SharedString>, path: Option<&SharedString>, cx: &mut Context<Self>) {
        let Some(changes) = &self.changes else { return };
        self.look.choose(changes, task);
        // 이 태스크가 코드를 고치지 않았으면 만든 결과를 보인다.
        let first = self.look.only.as_ref().filter(|_| self.look.code(changes).next().is_none()).and_then(|only| changes.files.iter().find(|file| file.by.contains(only)));
        let first = first.map(|file| file.path.clone());
        self.show_tab(Tab::Results, cx);
        match path.or(first.as_ref()) {
            Some(path) => self.see_file(path, cx),
            None => {
                self.look.seen.chosen = true;
                self.turn_to(None);
            }
        }
    }

    /// 이 파일로 간다. 접어 둔 파일이면 펼쳐서 보인다.
    fn see_file(&mut self, path: &SharedString, cx: &mut Context<Self>) {
        let Some(file) = self.changes.as_ref().and_then(|changes| changes.files.iter().find(|file| file.path == *path)).cloned() else { return };
        self.look.seen.chosen = true;
        self.turn_to((file.kind != Kind::Code).then(|| file.path.clone()));
        if file.kind != Kind::Code {
            return cx.notify();
        }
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
        // 다른 결과를 보는 동안에는 바뀐 곳을 오갈 코드가 없다.
        let away = self.look.seen.path.is_some();
        let files = self.look.code(changes).count();
        let label = match at.filter(|_| !away) {
            None if away && files == 1 => say!("{n} file", n = 1),
            None if away => say!("{n} files", n = files),
            Some(at) => say!("{at} of {n} changes", at = at + 1, n = count),
            None if count == 1 => say!("{n} change", n = count),
            None => say!("{n} changes", n = count),
        };
        let label = div().min_w_0().truncate().text_size(px(12.)).text_color(theme.faint).child(label);
        let tasks = self.tasks(changes, theme, cx);
        // 고를 태스크가 있으면 자리가 좁아, 바뀐 곳을 찾아다닐 때만 몇 번째인지 아래에 적는다.
        let (first, below) = match tasks {
            Some(tasks) => (tasks, at.filter(|_| !away).map(|_| label)),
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
            .when(!away, |this| {
                this.child(plain("previous", UP, theme).tooltip(|_, cx| Hint::view(say!("Previous change (Shift F7)"), cx)).on_click(cx.listener(|this, _, _, cx| this.step(-1, cx))))
                    .child(plain("next", DOWN, theme).tooltip(|_, cx| Hint::view(say!("Next change (F7)"), cx)).on_click(cx.listener(|this, _, _, cx| this.step(1, cx))))
            })
            .when(self.look.wide && !away, |this| {
                this.child(plain(id, path, theme).tooltip(move |_, cx| Hint::view(hint, cx)).on_click(cx.listener(|this, _, _, cx| {
                    this.look.split = !this.look.split;
                    cx.notify();
                })))
            });
        div().flex().flex_col().flex_none().px(px(8.)).pb(px(4.)).child(bar).children(below.map(|below| below.px(px(8.)).pb(px(4.))))
    }

    fn file(&self, file: &Changed, on: bool, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let path = file.path.clone();
        line_of(file, on, theme)
            .h(px(30.))
            .tooltip({
                let name = name_of(file.how);
                move |_, cx| Hint::view(name, cx)
            })
            .child(div().flex_1().min_w_0().truncate().text_color(color_of(file.how, theme)).when(file.how == How::Deleted, |this| this.line_through()).child(file.name.clone()))
            .child(counts(file.added, file.removed, theme))
            .on_click(cx.listener(move |this, _, _, cx| this.see_file(&path, cx)))
    }
}

/// 코드 말고 보일 결과가 있는가.
fn seen_any(changes: &Changes) -> bool {
    changes.files.iter().any(|file| file.kind != Kind::Code)
}

/// 목록의 한 줄.
fn line_of(file: &Changed, on: bool, theme: &Theme) -> Stateful<Div> {
    let hover = theme.tint(0.035, theme.bg);
    div()
        .id(SharedString::from(format!("file/{}", file.path)))
        .flex()
        .flex_none()
        .items_center()
        .gap(px(8.))
        .px(px(8.))
        .rounded(px(8.))
        .cursor_pointer()
        .text_size(px(13.))
        .map(|this| if on { this.bg(theme.tint(0.065, theme.bg)).font_weight(FontWeight::MEDIUM) } else { this.hover(move |style| style.bg(hover)) })
}
