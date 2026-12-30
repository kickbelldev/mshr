//! 왼쪽 칸: 새 요청 단추와, 프로젝트마다의 작업 목록. 무엇이 어디에 속하고 어떤 상태인지는 백본(bridge/features/board/groups.ts)이 정한다.

use gpui::{Context, Div, Entity, Focusable, FontWeight, MouseButton, MouseDownEvent, Pixels, Point, SharedString, Stateful, Subscription, Window, anchored, deferred, div, point, prelude::*, px};

use crate::{
    app::Desk,
    features::{
        board::wire::{Archive, Command, Group, GroupKind, Work},
        projects::{self, Next, wire::{Folder, Member}},
    },
    lib::{
        input::{Input, Submitted},
        parts::{ARCHIVE, CHEVRON, CLOSE, FOLDER, MORE, NEXT, PENCIL, PLUS, PROJECT, SEARCH, SLIDERS, TOP, TRASH, Hint, button, choice, icon, menu, menu_item, menu_rule, over, plain, progress, sheet, sign, state},
        theme::{Theme, mix},
        wire::Tone,
    },
    titlebar,
    wire::{Home, Works},
};

/// 한 작업에서 연 목록: 그 작업에 할 일(work가 있을 때), 또는 옮길 프로젝트.
pub struct Moving {
    key: SharedString,
    work: Option<Work>,
    /// 지금 속한 프로젝트
    project: Option<SharedString>,
    at: Point<Pixels>,
}

pub struct Finding {
    input: Entity<Input>,
    _watch: Subscription,
}

/// 목록의 그 자리에서 이름을 고친다.
pub struct Renaming {
    key: SharedString,
    input: Entity<Input>,
    _watch: [Subscription; 2],
}

/// macOS의 창 단추가 놓이는 폭
const LIGHTS: f32 = if cfg!(target_os = "macos") { 72. } else { 0. };

pub const WIDTH: f32 = 272.;

/// 읽어 달라는 스킬의 초안.
fn to_read(count: usize, theme: &Theme) -> Option<Div> {
    (count > 0).then(|| div().flex_none().text_size(px(12.)).text_color(theme.tone_text(Tone::User)).child(say!("{n} to read", n = count)))
}

impl Desk {
    pub fn sidebar(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let groups: Vec<_> = works.groups.iter().map(|group| self.group(group, works, theme, cx)).collect();
        let hover = mix(theme.ink, 0.04, theme.side);
        let another = div()
            .id("another")
            .flex()
            .items_center()
            .gap(px(8.))
            .h(px(32.))
            .px(px(10.))
            .rounded(px(8.))
            .text_size(px(12.5))
            .text_color(theme.faint)
            .cursor_pointer()
            .hover(move |style| style.bg(hover))
            .child(icon(PLUS, 14., 2., theme.faint))
            .child(say!("New project"))
            .on_click(cx.listener(|this, _, window, cx| this.new_project(vec![], Next::Open, window, cx)));
        let top = titlebar::grip(div().flex().flex_none().items_center().justify_end().gap(px(4.)).h(px(TOP)).px(px(10.)), cx);
        div()
            .flex()
            .flex_col()
            .flex_none()
            .w(px(WIDTH))
            .h_full()
            .bg(theme.side)
            .child(
                // 투명한 제목 줄 위에 그리므로 macOS의 창 단추 자리인 왼쪽을 비운다.
                top.map(|this| match &self.board.finding {
                    Some(finding) => this.child(
                        div()
                            .block_mouse_except_scroll()
                            .flex()
                            .flex_1()
                            .items_center()
                            .gap(px(8.))
                            .ml(px(LIGHTS))
                            .h(px(32.))
                            .pl(px(10.))
                            .pr(px(4.))
                            .rounded(px(8.))
                            .border_1()
                            .border_color(theme.line_strong)
                            .bg(theme.panel)
                            .text_size(px(13.))
                            .child(icon(SEARCH, 15., 2., theme.muted))
                            .child(div().flex_1().min_w_0().child(finding.input.clone()))
                            .child(plain("found", CLOSE, theme).size(px(24.)).on_click(cx.listener(|this, _, window, cx| this.leave_find(window, cx)))),
                    ),
                    None => this
                        .when(self.board.listed, |this| this.child(plain("find", SEARCH, theme).block_mouse_except_scroll().tooltip(|_, cx| Hint::view(say!("Find work"), cx)).on_click(cx.listener(|this, _, window, cx| this.find(window, cx)))))
                        .child(
                            sign("new", PLUS, 17., theme.ink, theme)
                                .block_mouse_except_scroll()
                                .when(self.composing() && !self.in_settings(), |this| this.bg(theme.tint(0.09, theme.side)))
                                .tooltip(|_, cx| Hint::view(say!("New"), cx))
                                .on_click(cx.listener(|this, _, window, cx| this.compose(window, cx))),
                        ),
                }),
            )
            .child(div().id("works").flex().flex_col().flex_1().min_h_0().gap(px(18.)).px(px(8.)).pt(px(6.)).pb(px(16.)).overflow_y_scroll().when(self.board.finding.is_some() && groups.is_empty(), |this| this.child(div().p(px(10.)).text_size(px(13.)).text_color(theme.muted).child(say!("No matches")))).children(groups).when(self.board.listed && self.board.finding.is_none(), |this| this.child(another)))
            .child(
                div().flex_none().p(px(8.)).child(
                    div()
                        .id("settings")
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .px(px(10.))
                        .h(px(34.))
                        .rounded(px(9.))
                        .text_size(px(13.))
                        .cursor_pointer()
                        .map(|this| if self.in_settings() { this.bg(theme.tint(0.075, theme.side)).font_weight(FontWeight::MEDIUM) } else { this.hover(move |style| style.bg(hover)) })
                        .child(icon(SLIDERS, 16., 1.8, theme.muted))
                        .child(div().flex_1().child(say!("Settings")))
                        // 읽어 달라는 초안은 사용자가 답할 것이다.
                        .children(to_read(works.shelf.waiting(), theme))
                        .on_click(cx.listener(|this, _, window, cx| this.open_settings(window, cx))),
                ),
            )
    }

    fn group(&self, group: &Group, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let title = div().min_w_0().truncate().text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).child(group.title.clone());
        let project = works.projects.iter().find(|project| group.kind == GroupKind::Project && project.id == group.id).cloned();
        let head = div().flex().items_center().gap(px(6.)).h(px(30.)).pl(px(10.)).pr(px(4.)).text_color(theme.faint);
        let head = match project {
            Some(project) => {
                let id = project.id.clone();
                let here = self.on_binder_of(&id);
                let (hover, open) = (mix(theme.ink, 0.04, theme.side), id.clone());
                head.id(SharedString::from(format!("name/{id}")))
                .rounded(px(9.))
                .cursor_pointer()
                .map(|this| if here { this.bg(theme.tint(0.075, theme.side)).text_color(theme.ink) } else { this.hover(move |style| style.bg(hover)) })
                .on_click(cx.listener(move |this, _, window, cx| this.open_binder(open.clone(), None, window, cx)))
                .child(title.flex_1())
                .children(to_read(works.shelf.drafts.iter().filter(|draft| draft.at.contains(&id)).count(), theme))
                .child(
                    sign(SharedString::from(format!("give/{id}")), PLUS, 15., theme.faint, theme)
                        .size(px(24.))
                        .tooltip(|_, cx| Hint::view(say!("New request in this project"), cx))
                        .on_click(cx.listener(move |this, _, window, cx| {
                            cx.stop_propagation();
                            this.compose_in(id.clone(), window, cx);
                        })),
                )
                .into_any_element()
            }
            None => head.child(title).into_any_element(),
        };
        let more = (group.more > 0 || group.wide).then(|| {
            let id = group.id.clone();
            let hover = theme.ink;
            div()
                .id(SharedString::from(format!("more/{id}")))
                .px(px(10.))
                .py(px(4.))
                .text_size(px(12.))
                .text_color(theme.faint)
                .cursor_pointer()
                .hover(move |style| style.text_color(hover))
                .child(if group.wide { say!("Show less").to_string() } else { say!("{n} more", n = group.more) })
                .on_click(cx.listener(move |this, _, _, _| this.send(Command::More { id: id.clone() })))
        });
        // 답을 기다리는 일은 맨 위에 따로 모인다.
        let empty = group.works.is_empty() && group.schedules.is_empty() && group.more == 0 && group.archive.is_none() && !works.groups.iter().any(|other| other.works.iter().any(|work| work.project == group.id));
        div()
            .flex()
            .flex_col()
            .gap(px(2.))
            .child(head)
            .children(group.schedules.iter().filter_map(|id| works.booked.cards.iter().find(|schedule| schedule.id == *id)).map(|schedule| self.schedule_row(schedule, theme, cx)))
            .children(group.works.iter().map(|work| self.work(work, works, group.kind != GroupKind::Project, theme, cx)))
            .when(empty, |this| this.child(div().px(px(10.)).pb(px(4.)).text_size(px(12.)).text_color(theme.faint).child(say!("Nothing here yet"))))
            .children(more)
            .children(group.archive.as_ref().map(|archive| self.archive(&group.id, archive, works, theme, cx)))
    }

    /// 프로젝트의 끝에 접어 두는, 치워 둔 일들.
    fn archive(&self, id: &SharedString, archive: &Archive, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let (hover, key) = (theme.ink, format!("archive/{id}"));
        let send = Command::More { id: key.clone().into() };
        let finding = self.board.finding.is_some();
        let head = div()
            .id(SharedString::from(key))
            .flex()
            .items_center()
            .gap(px(8.))
            .px(px(10.))
            .py(px(5.))
            .text_size(px(12.))
            .text_color(theme.faint)
            .child(icon(ARCHIVE, 14., 2., theme.faint))
            .child(say!("Archived"))
            .child(archive.count.to_string())
            .when(!finding, |this| {
                this.cursor_pointer()
                    .hover(move |style| style.text_color(hover))
                    .child(div().flex_1())
                    .child(icon(if archive.open { CHEVRON } else { NEXT }, 14., 2., theme.faint))
                    .on_click(cx.listener(move |this, _, _, _| this.send(send.clone())))
            });
        div().flex().flex_col().gap(px(2.)).child(head).children(archive.works.iter().map(|work| self.work(work, works, false, theme, cx)))
    }

    pub fn find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.board.finding.is_none() {
            let input = cx.new(|cx| Input::new(say!("Find work"), cx).line());
            let _watch = cx.observe(&input, |this, input, cx| {
                let text = input.read(cx).text().to_string();
                this.send(Command::Find { text });
            });
            self.board.finding = Some(Finding { input, _watch });
        }
        if let Some(finding) = &self.board.finding {
            finding.input.focus_handle(cx).focus(window, cx);
        }
        cx.notify();
    }

    pub(super) fn leave_find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.board.finding = None;
        self.send(Command::Find { text: String::new() });
        self.focus.focus(window, cx);
        cx.notify();
    }

    fn rename(&mut self, work: &Work, window: &mut Window, cx: &mut Context<Self>) {
        let input = cx.new(|cx| Input::new(say!("Name"), cx).line());
        input.update(cx, |input, cx| input.set_text(&work.title, window, cx));
        let focus = input.focus_handle(cx);
        focus.focus(window, cx);
        let _watch = [
            cx.subscribe_in(&input, window, |this, _, _: &Submitted, window, cx| this.leave_name(true, window, cx)),
            // 다른 곳을 누르면 쓴 대로 둔다.
            cx.on_blur(&focus, window, |this, window, cx| this.leave_name(true, window, cx)),
        ];
        self.board.renaming = Some(Renaming { key: work.key.clone(), input, _watch });
        cx.notify();
    }

    pub(super) fn leave_name(&mut self, keep: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Renaming { key, input, .. }) = self.board.renaming.take() else { return };
        if keep {
            let title = input.read(cx).text().trim().to_string();
            self.send(Command::Rename { key, title });
        }
        if input.focus_handle(cx).is_focused(window) {
            self.focus.focus(window, cx);
        }
        cx.notify();
    }

    /// 되돌릴 수 없으므로 무엇이 사라지는지 말하고 묻는다.
    pub(super) fn erase_sheet(&self, work: &Work, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let close = |this: &mut Self, cx: &mut Context<Self>| {
            this.board.erasing = None;
            cx.notify();
        };
        let (gone, put) = (work.key.clone(), work.key.clone());
        let warning = if work.loose {
            say!("The map, the chat and the files it made go away. Save the ones you want to keep first. This cannot be undone.")
        } else if work.unsaved {
            say!("The map, the chat and its worktree go away, with changes that are not in your folder yet. This cannot be undone.")
        } else {
            say!("The map and the chat go away. Your folder stays as it is. This cannot be undone.")
        };
        let buttons = div()
            .flex()
            .justify_end()
            .gap(px(8.))
            .pt(px(8.))
            .child(button("cancel", theme).child(say!("Cancel")).on_click(cx.listener(move |this, _, _, cx| close(this, cx))))
            .when(!work.archived, |this| {
                this.child(button("put", theme).child(say!("Archive")).on_click(cx.listener(move |this, _, _, cx| {
                    this.send(Command::Archive { key: put.clone(), on: true });
                    close(this, cx);
                })))
            })
            .child(button("erase", theme).border_color(theme.fail).text_color(theme.fail).child(say!("Delete")).on_click(cx.listener(move |this, _, _, cx| {
                this.send(Command::Erase { key: gone.clone() });
                this.forget(&gone);
                close(this, cx);
            })));
        let card = sheet("erasing", 440., theme)
            .on_mouse_down_out(cx.listener(move |this, _, _, cx| close(this, cx)))
            .child(div().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).child(say!("Delete “{title}”?", title = work.title)))
            .child(div().text_size(px(13.)).text_color(theme.muted).child(warning))
            .child(buttons);
        over(card)
    }

    fn open_move(&mut self, key: SharedString, project: Option<SharedString>, at: Point<Pixels>, cx: &mut Context<Self>) {
        self.board.menu = Some(Moving { key, work: None, project: project.filter(|id| !id.is_empty()), at });
        cx.notify();
    }

    /// 목록의 한 작업에 할 일.
    fn doing_to(&self, work: &Work, list: Stateful<Div>, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let item = |id: &'static str, path: &str, text: &'static str| menu_item(id, theme).child(icon(path, 15., 2., theme.muted)).child(div().flex_1().child(text));
        let (named, put) = (work.clone(), work.clone());
        let erased = work.clone();
        // 도는 일은 멈춘 뒤에 치우거나 지운다.
        let still = |item: Stateful<Div>, on_click: Box<dyn Fn(&mut Self, &mut Context<Self>)>, cx: &mut Context<Self>| {
            if work.busy {
                return item.opacity(0.4).cursor_default().tooltip(|_, cx| Hint::view(say!("Stop it first"), cx));
            }
            item.on_click(cx.listener(move |this, _, _, cx| {
                this.board.menu = None;
                on_click(this, cx);
                cx.notify();
            }))
        };
        let archive = item("archive", ARCHIVE, if work.archived { say!("Unarchive") } else { say!("Archive") });
        let archive = still(archive, Box::new(move |this, _| this.send(Command::Archive { key: put.key.clone(), on: !put.archived })), cx);
        list.child(item("rename", PENCIL, say!("Rename")).on_click(cx.listener(move |this, _, window, cx| {
            this.board.menu = None;
            this.rename(&named, window, cx);
        })))
        .child(archive)
        .child(item("moving", FOLDER, say!("Move to another project")).child(icon(NEXT, 14., 2., theme.faint)).on_click(cx.listener(|this, _, _, cx| {
            if let Some(menu) = &mut this.board.menu {
                menu.work = None;
            }
            cx.notify();
        })))
        .when(work.own, |this| {
            let red = menu_item("delete", theme).text_color(theme.fail).child(icon(TRASH, 15., 2., theme.fail)).child(div().flex_1().child(say!("Delete…")));
            this.child(menu_rule(theme)).child(still(red, Box::new(move |this, _| this.board.erasing = Some(erased.clone())), cx))
        })
    }

    /// 옮길 프로젝트를 고르는 목록. 새 프로젝트로 옮기면 그 일의 폴더를 처음부터 넣어 둔다.
    pub(super) fn moving(&self, menu_of: &Moving, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let key = menu_of.key.clone();
        let list = menu("move", theme)
            .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                this.board.menu = None;
                cx.notify();
            }));
        let place = |list: Stateful<Div>| deferred(anchored().position(menu_of.at).snap_to_window_with_margin(px(8.)).child(list)).with_priority(1);
        if let Some(work) = &menu_of.work {
            return place(self.doing_to(work, list.min_w(px(200.)), theme, cx));
        }
        let list = list
            .child(div().px(px(10.)).pt(px(5.)).pb(px(3.)).text_size(px(12.)).text_color(theme.faint).child(say!("Move to")))
            .children(works.projects.iter().map(|project| {
                let here = menu_of.project.as_ref() == Some(&project.id);
                let (key, project_id) = (key.clone(), project.id.clone());
                choice(SharedString::from(format!("to/{project_id}")), here, project.name.clone(), theme).on_click(cx.listener(move |this, _, _, cx| {
                    this.board.menu = None;
                    if !here {
                        this.send(Command::Move { key: key.clone(), project: project_id.clone() });
                    }
                    cx.notify();
                }))
            }))
            .when(!works.projects.is_empty(), |this| this.child(menu_rule(theme)))
            .child(choice("to/new", false, say!("New project…"), theme).on_click(cx.listener(move |this, _, window, cx| {
                // 열쇠는 폴더로 시작한다 (bridge/entities/work/place.ts의 keyOf).
                let path = key.split('\0').next().unwrap_or_default().to_string();
                let folder = this.works.folders.iter().find(|folder| *folder.path == *path).cloned();
                this.new_project(folder.into_iter().collect::<Vec<Folder>>(), Next::Move(key.clone()), window, cx);
            })));
        place(list)
    }

    /// 머리말에 적는, 보고 있는 일이 속한 곳. 누르면 다른 프로젝트로 옮긴다.
    pub fn belongs(&self, home: &Home, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let hover = theme.ink;
        let project = home.id.clone();
        div()
            .id("home")
            .flex()
            .min_w_0()
            .items_center()
            .gap(px(5.))
            .max_w(px(220.))
            .cursor_pointer()
            .hover(move |style| style.text_color(hover))
            .child(icon(if home.id.is_some() { PROJECT } else { FOLDER }, 14., 1.8, theme.faint))
            .child(div().min_w_0().truncate().child(home.name.clone()))
            // 목록이 열려 있으면 설명이 그 위를 덮으므로 띄우지 않는다.
            .when(self.board.menu.is_none(), |this| this.tooltip(|_, cx| Hint::view(say!("Move to another project"), cx)))
            // 누른 이름을 가리지 않게 머리말 줄 바로 아래에 연다.
            .on_mouse_down(MouseButton::Left, cx.listener(move |this, event: &MouseDownEvent, _, cx| this.open_move(this.works.at.clone(), project.clone(), point(event.position.x - px(24.), px(44.)), cx)))
    }

    /// 옮긴 작업이 쓰는 폴더가 새 프로젝트에 없으면, 그 폴더도 넣을지 묻는다.
    pub fn moved_note(&self, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let moved = self.board.moved.as_ref()?;
        let names = moved.missing.iter().map(|folder| folder.label.to_string()).collect::<Vec<_>>().join(", ");
        let note = div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(8.))
            .mx(px(20.))
            .mb(px(10.))
            .pl(px(12.))
            .pr(px(6.))
            .py(px(6.))
            .rounded(px(8.))
            .text_size(px(13.))
            .bg(theme.sunken)
            .child(div().flex_1().min_w_0().child(say!("Moved to {project}. It works in {folders}, not in the project yet.", project = moved.name, folders = names)))
            .child(button("join", theme).h(px(28.)).child(say!("Add to {project}", project = moved.name)).on_click(cx.listener(|this, _, _, cx| this.join(cx))))
            .child(button("leave", theme).h(px(28.)).child(say!("Not now")).on_click(cx.listener(|this, _, _, cx| {
                this.moved(None, cx);
            })));
        Some(note)
    }

    fn join(&mut self, cx: &mut Context<Self>) {
        let Some(moved) = self.board.moved.take() else { return };
        if let Some(project) = self.works.projects.iter().find(|project| project.id == moved.project) {
            let folders = project.folders.iter().chain(&moved.missing).map(|folder| Member { path: folder.path.clone(), setup: folder.setup.clone() }).collect();
            self.send(projects::wire::Command::Project { id: Some(project.id.clone()), name: project.name.to_string(), folders });
        }
        cx.notify();
    }

    /// placed: 묶음의 제목이 프로젝트의 이름이 아니라서, 올려놓으면 어디의 일인지 알린다.
    pub fn work(&self, work: &Work, works: &Works, placed: bool, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let here = work.key == works.at && self.on_work();
        let key = work.key.clone();
        let of = work.clone();
        let open_menu = move |this: &mut Self, event: &MouseDownEvent, _: &mut Window, cx: &mut Context<Self>| {
            cx.stop_propagation();
            this.open_move(of.key.clone(), Some(of.project.clone()), event.position, cx);
            if let Some(menu) = &mut this.board.menu {
                menu.work = Some(of.clone());
            }
        };
        let (hover, press) = (mix(theme.ink, 0.04, theme.side), mix(theme.ink, 0.1, theme.side));
        let place = Some(work.place.clone()).filter(|place| placed && !place.is_empty() && self.board.menu.is_none());
        let picture = match work.share.filter(|_| &*work.look == "working") {
            Some(share) => progress(share, 16., theme),
            None => state(work.tone, &work.look, &work.icon, 16., theme),
        };
        div()
            .id(work.key.clone())
            .group("work")
            .flex()
            .gap(px(10.))
            .px(px(10.))
            .py(px(8.))
            .rounded(px(9.))
            .cursor_pointer()
            .map(|this| if here { this.bg(theme.tint(0.075, theme.side)) } else { this.hover(move |style| style.bg(hover)) })
            .when_some(place, |this, place| this.tooltip(move |_, cx| Hint::view(place.clone(), cx)))
            .on_mouse_down(MouseButton::Right, cx.listener(open_menu.clone()))
            .on_click(cx.listener(move |this, _, window, cx| {
                this.open_work(&key, window, cx);
            }))
            .child(div().flex_none().pt(px(2.)).child(picture))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .gap(px(1.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .child(match self.board.renaming.as_ref().filter(|renaming| renaming.key == work.key) {
                                Some(renaming) => div().flex_1().min_w_0().text_size(px(13.)).border_b_1().border_color(theme.ink).on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation()).child(renaming.input.clone()),
                                None => div().flex_1().min_w_0().truncate().text_size(px(13.)).line_height(px(19.)).font_weight(if here { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM }).when(work.archived, |this| this.text_color(theme.muted)).child(work.title.clone()),
                            })
                            .child(
                                // 올려놓으면 시각 자리에 할 일을 펴는 단추가 나온다.
                                div()
                                    .relative()
                                    .flex_none()
                                    .child(div().text_size(px(11.5)).line_height(px(17.)).text_color(theme.faint).group_hover("work", |style| style.opacity(0.)).child(work.when.clone()))
                                    .child(
                                        div()
                                            .id("more")
                                            .absolute()
                                            .right(px(-4.))
                                            .top(px(-3.))
                                            .opacity(0.)
                                            .group_hover("work", |style| style.opacity(1.))
                                            .px(px(4.))
                                            .py(px(2.))
                                            .rounded(px(6.))
                                            .hover(move |style| style.bg(press))
                                            .child(icon(MORE, 16., 3., theme.muted))
                                            .on_click(|_, _, cx| cx.stop_propagation())
                                            .on_mouse_down(MouseButton::Left, cx.listener(open_menu)),
                                    ),
                            ),
                    )
                    .child(div().truncate().text_size(px(12.)).line_height(px(17.)).text_color(theme.muted).child(work.detail.clone())),
            )
    }
}
