//! 왼쪽 칸: 새 요청 단추와, 프로젝트마다의 작업 목록. 무엇이 어디에 속하고 어떤 상태인지는 다리(bridge/works.ts)가 정한다.

use gpui::{AnyElement, Context, Div, FontWeight, MouseButton, MouseDownEvent, Pixels, Point, SharedString, Stateful, Window, anchored, deferred, div, point, prelude::*, px};

use crate::{
    app::{Desk, Hint},
    parts::{BOOK, FOLDER, MORE, PLUS, PROJECT, button, choice, icon, menu, menu_rule, plain, state},
    project::Next,
    scene::{Command, Folder, Group, GroupKind, Home, Member, Moved, Tone, Work, Works},
    theme::{Theme, mix},
};

/// 작업을 옮길 프로젝트를 고르는 목록.
pub struct Moving {
    key: SharedString,
    /// 지금 속한 프로젝트
    project: Option<SharedString>,
    at: Point<Pixels>,
}

pub const WIDTH: f32 = 296.;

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
            .text_size(px(13.))
            .text_color(theme.muted)
            .cursor_pointer()
            .hover(move |style| style.bg(hover))
            .child(icon(PLUS, 14., 2., theme.muted))
            .child(say!("New project"))
            .on_click(cx.listener(|this, _, window, cx| this.new_project(vec![], Next::Compose, window, cx)));
        div()
            .flex()
            .flex_col()
            .flex_none()
            .w(px(WIDTH))
            .h_full()
            .border_r_1()
            .border_color(theme.line)
            .bg(theme.side)
            .child(
                // 투명한 제목 줄 위에 그리므로 macOS의 창 단추 자리인 왼쪽을 비운다.
                div().flex().flex_none().items_center().justify_end().h(px(56.)).px(px(12.)).child(
                    button("new", theme)
                        .when(self.composing() && !self.shelf.open, |this| this.border_color(theme.ink))
                        .child(icon(PLUS, 15., 2.2, theme.ink))
                        .child(say!("New"))
                        .on_click(cx.listener(|this, _, window, cx| this.compose(window, cx))),
                ),
            )
            .child(div().id("works").flex().flex_col().flex_1().min_h_0().gap(px(18.)).px(px(8.)).pt(px(6.)).pb(px(16.)).overflow_y_scroll().children(groups).when(self.listed, |this| this.child(another)))
            .child(
                div().flex_none().p(px(8.)).border_t_1().border_color(theme.line).child(
                    div()
                        .id("skills")
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .px(px(10.))
                        .h(px(34.))
                        .rounded(px(9.))
                        .text_size(px(13.))
                        .font_weight(FontWeight::MEDIUM)
                        .cursor_pointer()
                        .map(|this| if self.shelf.open { this.bg(theme.panel).shadow_xs() } else { this.hover(move |style| style.bg(hover)) })
                        .child(icon(BOOK, 16., 2., theme.muted))
                        .child(div().flex_1().child(say!("Skills")))
                        // 읽어 달라는 초안은 사용자가 답할 것이다.
                        .child(match works.shelf.drafts.len() {
                            0 => div().font_weight(FontWeight::NORMAL).text_color(theme.muted).child(works.shelf.count().to_string()),
                            n => div().text_color(theme.tone_text(Tone::User)).child(say!("{n} to read", n = n)),
                        })
                        .on_click(cx.listener(|this, _, window, cx| this.open_shelf(window, cx))),
                ),
            )
    }

    fn group(&self, group: &Group, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let title = div().min_w_0().truncate().text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).child(group.title.clone());
        let project = works.projects.iter().find(|project| group.kind == GroupKind::Project && project.id == group.id).cloned();
        let head = div().flex().items_center().gap(px(6.)).h(px(28.)).pl(px(10.)).pr(px(4.)).text_color(theme.muted);
        let head = match project {
            Some(project) => {
                let id = project.id.clone();
                head.child(
                    div().id(SharedString::from(format!("name/{id}"))).flex().min_w_0().cursor_pointer().hover(|style| style.underline()).child(title).tooltip(|_, cx| Hint::view(say!("Edit project"), cx)).on_click(
                        cx.listener(move |this, _, window, cx| this.edit_project(&project, window, cx)),
                    ),
                )
                .child(div().flex_1())
                .child(
                    plain(SharedString::from(format!("give/{id}")), PLUS, theme)
                        .size(px(24.))
                        .tooltip(|_, cx| Hint::view(say!("New request in this project"), cx))
                        .on_click(cx.listener(move |this, _, window, cx| this.compose_in(id.clone(), window, cx))),
                )
            }
            None if group.kind == GroupKind::You => head.text_color(theme.tone_text(Tone::User)).child(title).child(div().text_size(px(12.)).child(group.works.len().to_string())),
            None => head.child(title),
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
        let empty = group.works.is_empty() && group.more == 0 && !works.groups.iter().any(|other| other.works.iter().any(|work| work.project == group.id));
        div()
            .flex()
            .flex_col()
            .gap(px(2.))
            .child(head)
            .children(group.works.iter().map(|work| self.work(work, works, theme, cx)))
            .when(empty, |this| this.child(div().px(px(10.)).pb(px(4.)).text_size(px(12.)).text_color(theme.faint).child(say!("Nothing here yet"))))
            .children(more)
    }

    pub fn open_move(&mut self, key: SharedString, project: Option<SharedString>, at: Point<Pixels>, cx: &mut Context<Self>) {
        self.menu = Some(Moving { key, project: project.filter(|id| !id.is_empty()), at });
        cx.notify();
    }

    /// 옮길 프로젝트를 고르는 목록. 새 프로젝트로 옮기면 그 일의 폴더를 처음부터 넣어 둔다.
    pub fn moving(&self, menu_of: &Moving, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let key = menu_of.key.clone();
        let list = menu("move", theme)
            .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                this.menu = None;
                cx.notify();
            }))
            .child(div().px(px(10.)).pt(px(5.)).pb(px(3.)).text_size(px(12.)).text_color(theme.faint).child(say!("Move to")))
            .children(works.projects.iter().map(|project| {
                let here = menu_of.project.as_ref() == Some(&project.id);
                let (key, project_id) = (key.clone(), project.id.clone());
                choice(SharedString::from(format!("to/{project_id}")), here, project.name.clone(), theme).on_click(cx.listener(move |this, _, _, cx| {
                    this.menu = None;
                    if !here {
                        this.send(Command::Move { key: key.clone(), project: project_id.clone() });
                    }
                    cx.notify();
                }))
            }))
            .when(!works.projects.is_empty(), |this| this.child(menu_rule(theme)))
            .child(choice("to/new", false, say!("New project…"), theme).on_click(cx.listener(move |this, _, window, cx| {
                // 열쇠는 폴더로 시작한다 (bridge/works.ts의 keyOf).
                let path = key.split('\0').next().unwrap_or_default().to_string();
                let folder = this.works.folders.iter().find(|folder| *folder.path == *path).cloned();
                this.new_project(folder.into_iter().collect::<Vec<Folder>>(), Next::Move(key.clone()), window, cx);
            })));
        deferred(anchored().position(menu_of.at).snap_to_window_with_margin(px(8.)).child(list)).with_priority(1)
    }

    /// 머리말에 적는, 보고 있는 일이 속한 곳. 누르면 다른 프로젝트로 옮긴다.
    pub fn belongs(&self, home: &Home, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let hover = theme.ink;
        let project = home.id.clone();
        div()
            .id("home")
            .flex()
            .flex_none()
            .items_center()
            .gap(px(5.))
            .max_w(px(220.))
            .text_size(px(12.))
            .text_color(theme.muted)
            .cursor_pointer()
            .hover(move |style| style.text_color(hover))
            .child(icon(if home.id.is_some() { PROJECT } else { FOLDER }, 14., 2., theme.muted))
            .child(div().min_w_0().truncate().child(home.name.clone()))
            // 목록이 열려 있으면 설명이 그 위를 덮으므로 띄우지 않는다.
            .when(self.menu.is_none(), |this| this.tooltip(|_, cx| Hint::view(say!("Move to another project"), cx)))
            // 누른 이름을 가리지 않게 머리말 줄 바로 아래에 연다.
            .on_mouse_down(MouseButton::Left, cx.listener(move |this, event: &MouseDownEvent, _, cx| this.open_move(this.works.at.clone(), project.clone(), point(event.position.x - px(24.), px(44.)), cx)))
    }

    /// 옮긴 작업이 쓰는 폴더가 새 프로젝트에 없으면, 그 폴더도 넣을지 묻는다.
    pub fn moved_note(&self, moved: &Moved, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let names = moved.missing.iter().map(|folder| folder.label.to_string()).collect::<Vec<_>>().join(", ");
        div()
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
                this.moved = None;
                cx.notify();
            })))
    }

    fn join(&mut self, cx: &mut Context<Self>) {
        let Some(moved) = self.moved.take() else { return };
        if let Some(project) = self.works.projects.iter().find(|project| project.id == moved.project) {
            let folders = project.folders.iter().chain(&moved.missing).map(|folder| Member { path: folder.path.clone(), setup: folder.setup.clone() }).collect();
            self.send(Command::Project { id: Some(project.id.clone()), name: project.name.to_string(), folders });
        }
        cx.notify();
    }

    fn work(&self, work: &Work, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let here = work.key == works.at && self.on_work();
        let key = work.key.clone();
        let (menu_key, project) = (work.key.clone(), work.project.clone());
        let open_menu = move |this: &mut Self, event: &MouseDownEvent, _: &mut Window, cx: &mut Context<Self>| {
            cx.stop_propagation();
            this.open_move(menu_key.clone(), Some(project.clone()), event.position, cx);
        };
        let (hover, press) = (mix(theme.ink, 0.04, theme.side), mix(theme.ink, 0.1, theme.side));
        let small = || div().text_size(px(12.)).line_height(px(17.)).text_color(theme.faint);
        let place = |on: bool| (on && !work.place.is_empty()).then(|| small().flex_none().max_w(px(110.)).truncate().child(work.place.clone()));
        // 끝난 일은 다 끝난 막대뿐이라 그리지 않는다.
        let track = (work.tone != Tone::Done && !(work.track.is_empty() && work.place.is_empty())).then(|| {
            div()
                .flex()
                .items_center()
                .gap(px(10.))
                .min_h(px(18.))
                .pt(px(5.))
                .child(track(&work.track, theme))
                .children(place(true))
        });
        div()
            .id(work.key.clone())
            .group("work")
            .flex()
            .gap(px(10.))
            .p(px(10.))
            .rounded(px(9.))
            .border_1()
            .border_color(if here { theme.line.into() } else { gpui::transparent_black() })
            .cursor_pointer()
            .map(|this| if here { this.bg(theme.panel).shadow_xs() } else { this.hover(move |style| style.bg(hover)) })
            .on_mouse_down(MouseButton::Right, cx.listener(open_menu.clone()))
            .on_click(cx.listener(move |this, _, window, cx| {
                this.show_work(window, cx);
                this.send(Command::Open { key: key.clone() });
                cx.notify();
            }))
            .child(div().flex_none().pt(px(2.)).child(state(work.tone, &work.look, &work.icon, 16., theme)))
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
                            .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).line_height(px(20.)).font_weight(FontWeight::SEMIBOLD).child(work.title.clone()))
                            .child(
                                // 올려놓으면 시각 자리에 옮기는 단추가 나온다.
                                div()
                                    .relative()
                                    .flex_none()
                                    .child(small().group_hover("work", |style| style.opacity(0.)).child(work.when.clone()))
                                    .child(
                                        div()
                                            .id("move")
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
                    .child(
                        div()
                            .flex()
                            .gap(px(8.))
                            .child(small().flex_1().min_w_0().truncate().text_color(if matches!(work.tone, Tone::User | Tone::Failed) { theme.tone_text(work.tone) } else { theme.muted }).child(work.detail.clone()))
                            .children(place(work.tone == Tone::Done)),
                    )
                    .children(track),
            )
    }
}

/// 단계마다 세로로 쌓은 막대. 왼쪽부터 어디까지 갔는지 보인다.
fn track(stages: &[Vec<Tone>], theme: &Theme) -> AnyElement {
    let color = |tone: Tone| if matches!(tone, Tone::Pending | Tone::Removed) { theme.line_strong } else { theme.tone(tone) };
    div()
        .flex()
        .flex_1()
        .items_center()
        .min_w_0()
        .gap(px(4.))
        .children(stages.iter().map(|stage| {
            div()
                .flex()
                .flex_col()
                .flex_1()
                .max_w(px(20.))
                .gap(px(3.))
                .children(stage.iter().map(|tone| div().h(px(4.)).rounded(px(2.)).bg(color(*tone))))
        }))
        .into_any_element()
}
