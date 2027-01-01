//! 고른 태스크: 지금 무엇을 하고 있나, 무엇이 잘못됐나. 도는 동안에는 새로 생긴 것을 따라 내려간다.

use std::{collections::HashSet, ops::Range, slice::from_ref, sync::Arc};

use gpui::{
    AnyElement, App, ClickEvent, ClipboardItem, Context, Div, FontWeight, ListHorizontalSizingBehavior, Point, ScrollHandle, ScrollStrategy, SharedString, UniformListScrollHandle, Window, div,
    prelude::*, px, uniform_list,
};

use crate::{
    app::Desk,
    features::{
        talk,
        task::wire::{Detail, Doing, DoingState, Drawer, StepShown, TaskNow, Touched, View},
    },
    lib::{
        files::counts,
        parts::{AGAIN, CHEVRON, CLOSE, COPY, NEXT, STOP, Hint, blocks, button, floating, icon, mark, plain, primary, row, state},
        pick::{self, Key},
        theme::{MONO, Theme, mix},
        wire::{LogLine, LogLook, Tone},
    },
};

/// 판과 그 오른쪽 여백.
pub const WIDTH: f32 = 468.;
const PAD: f32 = 18.;
const LINE: f32 = 18.;

/// 고른 태스크에서 사용자가 펼치고 고른 것. 다른 태스크를 고르면 처음으로 돌아간다.
#[derive(Default)]
pub struct Sight {
    view: usize,
    /// 처음과 반대로 펼치거나 접은 일
    turned: HashSet<SharedString>,
    /// 펼친 줄
    opened: HashSet<SharedString>,
    scroll: ScrollHandle,
    log: UniformListScrollHandle,
    /// 리드에게 고치라고 했거나(fix) 다시 돌리라고 했는가. 그때의 상태와 함께 두어, 태스크가 움직이면 다시 시킬 수 있다.
    asked: Option<(SharedString, bool)>,
    /// 리드에게 하는 말에서 이 태스크를 뗐는가.
    pub(super) apart: bool,
}

impl Sight {
    pub fn failed(&mut self) {
        self.asked = None;
    }

    /// 맨 아래를 보고 있었는가. 다 들어가 스크롤이 없으면 그렇다고 본다.
    fn at_end(&self) -> [bool; 2] {
        let near = |offset: Point<gpui::Pixels>, max: Point<gpui::Pixels>| -offset.y >= max.y - px(4.);
        [near(self.scroll.offset(), self.scroll.max_offset()), self.log.is_scrolled_to_end().unwrap_or(true)]
    }

    fn follow(&self, [body, log]: [bool; 2]) {
        if body {
            self.scroll.scroll_to_bottom();
        }
        if log {
            self.log.scroll_to_bottom();
        }
    }
}

impl Desk {
    pub fn worked(&mut self, task: Option<TaskNow>, cx: &mut Context<Self>) {
        let id = |task: &Option<TaskNow>| task.as_ref().map(|task| task.id.clone());
        let live = task.as_ref().is_some_and(|task| task.live);
        if id(&task) != id(&self.task.now) {
            self.task.sight = Sight::default();
            self.task.sight.follow([live; 2]);
        } else if live {
            // 글을 고르는 동안에는 마우스 밑에서 움직이지 않게 한다.
            if !pick::picking(cx) {
                self.task.sight.follow(self.task.sight.at_end());
            }
            self.task.sight.asked = None;
        }
        self.task.now = task;
        cx.notify();
    }

    /// 원본 로그는 실패한 곳부터, 아니면 끝부터 보인다.
    fn look_at(&mut self, view: usize, cx: &mut Context<Self>) {
        self.task.sight.view = view;
        if let Some(log) = self.task.now.as_ref().and_then(|task| task.views.get(view)?.log.clone()) {
            match log.iter().position(|line| line.look == Some(LogLook::Error)) {
                Some(line) => self.task.sight.log.scroll_to_item(line, ScrollStrategy::Center),
                None => self.task.sight.log.scroll_to_bottom(),
            }
        }
        cx.notify();
    }

    pub fn task_panel(&self, detail: &Detail, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        // 다른 태스크를 막 골랐으면 그 태스크의 것이 올 때까지 비워 둔다.
        let task = self.task.now.as_ref().filter(|task| task.id == detail.row.id);
        let views = task.map_or(&[][..], |task| &task.views);
        let view = views.get(self.task.sight.view).or(views.first());
        let (id, acts) = (detail.row.id.clone(), detail.acts);
        let stop = acts.stop.then(|| {
            let id = id.clone();
            plain("stop-task", STOP, theme).tooltip(|_, cx| Hint::view(say!("Stop this task"), cx)).on_click(cx.listener(move |this, _, _, _| this.send(talk::wire::Command::Halt { id: id.clone() })))
        });
        // 실패한 태스크는 아래에 큰 단추로 둔다.
        let again = (acts.again && detail.row.tone != Tone::Failed && self.asked(detail).is_none())
            .then(|| plain("again", AGAIN, theme).tooltip(|_, cx| Hint::view(say!("Run again, and the tasks that use its result"), cx)).on_click(self.run_again(from_ref(&id), cx)));
        let head = div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(12.))
            .min_h(px(66.))
            .pl(px(PAD))
            .pr(px(10.))
            .py(px(10.))
            .border_b_1()
            .border_color(theme.line)
            .child(mark(&detail.row.mark, 22., theme))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .child(div().text_size(px(14.5)).line_height(px(20.)).font_weight(FontWeight::SEMIBOLD).line_clamp(2).child(detail.row.title.clone()))
                    .child(div().truncate().text_size(px(12.)).line_height(px(18.)).text_color(theme.tone_text(detail.row.tone)).child(detail.status.clone())),
            )
            .children(self.views(views, theme, cx))
            .child(div().flex().flex_none().gap(px(2.)).children(stop).children(again).child(plain("close", CLOSE, theme).on_click(cx.listener(|this, _, _, cx| this.close(cx)))));
        let body = match view.and_then(|view| view.log.clone().map(|log| (view, log))) {
            Some((view, log)) => self.log(view, log, theme, cx).into_any_element(),
            None => self.overview(detail, task, view, theme, cx).into_any_element(),
        };
        div().flex_none().w(px(WIDTH)).h_full().pr(px(16.)).pb(px(16.)).child(floating(theme).occlude().flex().flex_col().size_full().overflow_hidden().child(head).child(body))
    }

    fn views(&self, views: &[View], theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let tab = |(i, view): (usize, &View)| {
            let on = i == self.task.sight.view;
            div()
                .id(SharedString::from(format!("view/{i}")))
                .px(px(9.))
                .py(px(3.))
                .rounded(px(6.))
                .cursor_pointer()
                .whitespace_nowrap()
                .map(|this| if on { this.bg(theme.panel).font_weight(FontWeight::MEDIUM) } else { this.text_color(theme.muted) })
                .child(view.label.clone())
                .on_click(cx.listener(move |this, _, _, cx| this.look_at(i, cx)))
        };
        (views.len() > 1).then(|| div().flex().flex_none().p(px(2.)).rounded(px(8.)).bg(theme.sunken).text_size(px(12.)).line_height(px(18.)).children(views.iter().enumerate().map(tab)))
    }

    /// 로그 전체. 길어도 보이는 줄만 그린다.
    fn log(&self, view: &View, log: Arc<Vec<LogLine>>, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let widest = log.iter().enumerate().max_by_key(|(_, line)| line.text.len()).map(|(i, _)| i);
        let (lines_of, colors) = (log.clone(), *theme);
        let lines = uniform_list("log", log.len(), move |range: Range<usize>, _, _| range.filter_map(|i| Some((i, lines_of.get(i)?))).map(|(i, line)| log_line(Key::Line(i), line, &colors).whitespace_nowrap().px(px(PAD))).collect::<Vec<_>>())
            .track_scroll(&self.task.sight.log)
            .with_width_from_item(widest)
            .with_horizontal_sizing_behavior(ListHorizontalSizingBehavior::Unconstrained)
            .size_full();
        let lines = pick::area("log", self.task.sight.log.0.borrow().base_handle.clone(), &self.focus, lines).log(log.clone());
        let copy = plain("copy", COPY, theme).tooltip(|_, cx| Hint::view(say!("Copy the log"), cx)).on_click(cx.listener(move |_, _, _, cx| {
            let text = log.iter().map(|line| line.text.as_ref()).collect::<Vec<_>>().join("\n");
            cx.write_to_clipboard(ClipboardItem::new_string(text));
        }));
        div()
            .relative()
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .children(view.note.clone().map(|note| div().flex_none().px(px(PAD)).pt(px(10.)).text_size(px(12.)).text_color(theme.muted).child(note)))
            .child(div().flex_1().min_h_0().py(px(10.)).font_family(MONO).text_size(px(11.5)).child(lines))
            .child(div().absolute().top(px(8.)).right(px(10.)).rounded(px(7.)).bg(theme.panel).child(copy))
    }

    fn overview(&self, detail: &Detail, task: Option<&TaskNow>, view: Option<&View>, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let top = detail.top.iter().enumerate().map(|(i, top)| {
            blocks(format!("top/{i}"), &top.blocks, theme).when(top.error, |this| this.px(px(12.)).py(px(10.)).rounded(px(8.)).bg(mix(theme.fail, 0.08, theme.panel)))
        });
        let files = task.map_or(&[][..], |task| &task.files);
        let page = div()
            .id("task")
            .track_scroll(&self.task.sight.scroll)
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .text_size(px(13.))
            .line_height(px(19.5))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_none()
                    .gap(px(12.))
                    .px(px(PAD))
                    .py(px(16.))
                    .children(top)
                    .children(view.map(|view| self.seen(view, theme, cx).when(!detail.top.is_empty(), |this| this.pt(px(14.)).border_t_1().border_color(theme.line))))
                    .when(detail.row.tone == Tone::Failed, |this| this.children(self.mend(detail, theme, cx))),
            )
            // 내용이 짧으면 접힌 줄들은 판의 바닥에 붙는다.
            .child(div().flex_1())
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_none()
                    .px(px(PAD))
                    .pb(px(6.))
                    .when(!files.is_empty(), |this| this.child(self.files(files, theme, cx)))
                    .children(detail.folds.iter().map(|fold| self.fold(fold, theme, cx))),
            );
        pick::area("task", self.task.sight.scroll.clone(), &self.focus, page)
    }

    fn seen(&self, view: &View, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let steps = view.steps.iter().flatten().enumerate().map(|(i, step)| match step {
            StepShown::Said(text) => blocks(format!("step/{i}"), text, theme).py(px(4.)).into_any_element(),
            StepShown::Did(doing) => self.doing(doing, theme, cx).into_any_element(),
        });
        let title = view.title.clone().map(|title| {
            div()
                .flex()
                .flex_col()
                .gap(px(3.))
                .child(div().text_size(px(14.)).line_height(px(20.)).font_weight(FontWeight::SEMIBOLD).line_clamp(4).child(pick::text("title", title)))
                .children(view.about.clone().map(|about| div().font_family(MONO).text_size(px(11.5)).text_color(theme.muted).line_clamp(2).child(pick::text("about", about))))
        });
        div()
            .flex()
            .flex_col()
            .gap(px(12.))
            .children(view.note.clone().map(|note| div().text_color(theme.muted).child(note)))
            .children(title)
            .children(view.excerpt.as_ref().map(|lines| printed("excerpt", lines, theme)))
            .when(view.steps.as_ref().is_some_and(|steps| !steps.is_empty()), |this| this.child(div().flex().flex_col().gap(px(2.)).children(steps)))
    }

    /// 한 일 한 줄. 자세한 것이 있으면 눌러서 펼치고 접는다.
    fn doing(&self, doing: &Doing, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let open = !doing.lines.is_empty() && doing.open != self.task.sight.turned.contains(&doing.id);
        let busy = doing.state == DoingState::Open;
        let (id, name, hover) = (doing.id.clone(), format!("lines/{}", doing.id), theme.sunken);
        let line = div()
            .id(SharedString::from(format!("did/{id}")))
            .flex()
            .items_center()
            .gap(px(9.))
            .mx(px(-6.))
            .px(px(6.))
            .py(px(3.))
            .rounded(px(6.))
            .child(if busy { state(Tone::Working, "working", "", 15., theme) } else { icon(&doing.icon, 15., 2., theme.muted) })
            .child(div().flex_none().map(|this| if busy { this.font_weight(FontWeight::MEDIUM) } else { this.text_color(theme.muted) }).child(doing.verb.clone()))
            .child(div().flex_1().min_w_0().truncate().font_family(MONO).text_size(px(12.)).child(doing.what.clone()))
            .child(counts(doing.added, doing.removed, theme))
            .when(doing.state == DoingState::Failed, |this| this.child(div().flex_none().text_size(px(12.)).text_color(theme.fail).child(say!("Failed"))))
            .when(!doing.lines.is_empty(), |this| {
                this.cursor_pointer().hover(move |style| style.bg(hover)).on_click(cx.listener(move |this, _, _, cx| {
                    if !this.task.sight.turned.remove(&id) {
                        this.task.sight.turned.insert(id.clone());
                    }
                    cx.notify();
                }))
            });
        div().flex().flex_col().child(line).when(open, |this| this.child(printed(&name, &doing.lines, theme).ml(px(24.)).mt(px(4.)).mb(px(8.))))
    }

    /// 이 태스크를 두고 이미 시킨 것. 고치라고 했으면 true.
    fn asked(&self, detail: &Detail) -> Option<bool> {
        self.task.sight.asked.as_ref().filter(|(status, _)| *status == detail.status).map(|(_, fix)| *fix)
    }

    fn mend(&self, detail: &Detail, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let place = div().flex().items_center().gap(px(8.)).min_h(px(32.));
        if let Some(fix) = self.asked(detail) {
            return fix.then(|| place.text_color(theme.muted).child(say!("You asked the lead about this.")));
        }
        let (ids, acts) = (from_ref(&detail.row.id), detail.acts);
        (acts.fix || acts.again).then(|| {
            place
                .when(acts.fix, |this| this.child(primary("fix", true, theme).child(say!("Ask the lead to fix it")).on_click(self.ask_to_fix(ids, cx))))
                .when(acts.again, |this| this.child(if acts.fix { button("again", theme) } else { primary("again", true, theme) }.child(say!("Run again")).on_click(self.run_again(ids, cx))))
        })
    }

    /// 실패한 태스크들을 리드에게 고치라고 한다.
    pub fn ask_to_fix(&self, ids: &[SharedString], cx: &mut Context<Self>) -> impl Fn(&ClickEvent, &mut Window, &mut App) + 'static {
        self.ask_once(true, talk::wire::Command::Mend { ids: ids.to_vec() }, cx)
    }

    /// 끝난 태스크들을 그대로 다시 돌린다.
    pub fn run_again(&self, ids: &[SharedString], cx: &mut Context<Self>) -> impl Fn(&ClickEvent, &mut Window, &mut App) + 'static {
        self.ask_once(false, talk::wire::Command::Again { ids: ids.to_vec(), sure: false }, cx)
    }

    fn ask_once(&self, fix: bool, command: talk::wire::Command, cx: &mut Context<Self>) -> impl Fn(&ClickEvent, &mut Window, &mut App) + 'static {
        cx.listener(move |this, _, _, cx| {
            let status = this.scene().and_then(|scene| Some(scene.map.as_ref()?.detail.as_ref()?.status.clone()));
            this.task.sight.asked = status.map(|status| (status, fix));
            this.send(command.clone());
            cx.notify();
        })
    }

    /// 접어 둔 한 줄. 오른쪽에 무엇이 들었는지 조금 보인다.
    fn sheet(&self, title: SharedString, hint: AnyElement, inside: impl FnOnce(&mut Context<Self>) -> AnyElement, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let open = self.task.sight.opened.contains(&title);
        let line = div()
            .id(SharedString::from(format!("fold/{title}")))
            .flex()
            .items_center()
            .gap(px(8.))
            .h(px(38.))
            .cursor_pointer()
            .child(icon(if open { CHEVRON } else { NEXT }, 14., 2., theme.muted))
            .child(div().flex_none().font_weight(FontWeight::MEDIUM).child(title.clone()))
            .child(div().flex_1().min_w(px(12.)))
            .when(!open, |this| this.child(hint))
            .on_click(cx.listener(move |this, _, _, cx| {
                if !this.task.sight.opened.remove(&title) {
                    this.task.sight.opened.insert(title.clone());
                }
                cx.notify();
            }));
        div().flex().flex_col().border_t_1().border_color(theme.line).child(line).when(open, |this| this.child(div().pb(px(12.)).child(inside(cx))))
    }

    fn fold(&self, fold: &Drawer, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let hint = div().min_w_0().truncate().text_size(px(12.)).text_color(theme.muted).when(fold.mono, |this| this.font_family(MONO).text_size(px(11.5))).child(fold.hint.clone());
        let inside = |cx: &mut Context<Self>| {
            let id = |part: &str| SharedString::from(format!("fold/{}/{part}", fold.title));
            div()
                .flex()
                .flex_col()
                .gap(px(if fold.said.is_some() { 12. } else { 2. }))
                .children(fold.blocks.as_ref().map(|text| blocks(id("text"), text, theme)))
                .children(fold.rows.iter().flatten().map(|n| row(id(&n.id), n, None, theme).rounded(px(6.)).mx(px(-6.)).px(px(6.)).py(px(4.)).on_click(self.open(&n.id, cx))))
                .children(fold.said.iter().flatten().enumerate().map(|(i, said)| self.said(format!("detail/said/{i}"), said, theme, cx)))
                .into_any_element()
        };
        self.sheet(fold.title.clone(), hint.into_any_element(), inside, theme, cx)
    }

    /// 이 태스크가 고친 파일. 누르면 코드 탭에서 이 태스크가 고친 코드를 본다.
    fn files(&self, files: &[Touched], theme: &Theme, cx: &mut Context<Self>) -> Div {
        let [added, removed] = [files.iter().map(|file| file.added).sum(), files.iter().map(|file| file.removed).sum()];
        let hint = div()
            .flex()
            .flex_none()
            .gap(px(6.))
            .text_size(px(12.))
            .text_color(theme.muted)
            .child(if files.len() == 1 { say!("{n} file", n = 1) } else { say!("{n} files", n = files.len()) })
            .child(counts(added, removed, theme));
        let task = self.task.now.as_ref().map(|task| task.id.clone());
        let line = |file: &Touched, cx: &mut Context<Self>| {
            let (task, code, hover) = (task.clone(), file.code.clone(), theme.sunken);
            div()
                .id(SharedString::from(format!("touched/{}", file.path)))
                .flex()
                .items_center()
                .gap(px(8.))
                .mx(px(-6.))
                .px(px(6.))
                .py(px(3.))
                .rounded(px(6.))
                .child(div().flex_1().min_w_0().truncate().font_family(MONO).text_size(px(12.)).child(file.path.clone()))
                .child(counts(file.added, file.removed, theme))
                .when_some(code, |this, code| {
                    this.cursor_pointer()
                        .hover(move |style| style.bg(hover))
                        .tooltip(|_, cx| Hint::view(say!("See this in the results"), cx))
                        .on_click(cx.listener(move |this, _, _, cx| this.code_of(task.clone(), Some(&code), cx)))
                })
        };
        let inside = |cx: &mut Context<Self>| div().flex().flex_col().children(files.iter().map(|file| line(file, cx))).into_any_element();
        self.sheet(say!("Changed files").into(), hint.into_any_element(), inside, theme, cx)
    }
}

/// 로그나 바뀐 줄 몇 개. 긴 줄은 다음 줄로 넘긴다.
fn printed(id: &str, lines: &[LogLine], theme: &Theme) -> Div {
    div()
        .flex()
        .flex_col()
        .min_w_0()
        .py(px(6.))
        .rounded(px(8.))
        .border_1()
        .border_color(theme.line)
        .overflow_hidden()
        .font_family(MONO)
        .text_size(px(11.5))
        .children(lines.iter().enumerate().map(|(i, line)| log_line(format!("{id}/{i}").into(), line, theme).px(px(12.))))
}

fn log_line(key: Key, line: &LogLine, theme: &Theme) -> Div {
    let (text, sign) = line.shown();
    let text = div().line_height(px(LINE)).min_h(px(LINE)).child(pick::text(key, text).line(sign));
    match line.look {
        Some(LogLook::Error) => text.bg(mix(theme.fail, 0.09, theme.panel)).text_color(theme.fail),
        Some(LogLook::Added) => text.bg(mix(theme.tone(Tone::Done), 0.1, theme.panel)),
        Some(LogLook::Removed) => text.bg(mix(theme.fail, 0.09, theme.panel)),
        Some(LogLook::Head) => text.font_weight(FontWeight::BOLD),
        None => text.text_color(mix(theme.ink, 0.85, theme.panel)),
    }
}
