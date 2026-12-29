//! 새 작업 요청: 어느 프로젝트의 어느 폴더에서, 누구에게, 무엇을 맡길지.

use std::collections::HashSet;

use gpui::{Context, Entity, Focusable, FontWeight, SharedString, Window, deferred, div, prelude::*, px};

use crate::{
    app::Desk,
    input::{Input, Submitted},
    parts::{CHECK, CHEVRON, FOLDER, PROJECT, SHIELD, button, floating, icon, logo, menu, menu_item, menu_rule, primary},
    project::Next,
    scene::{Command, Folder, Project, Started, Works},
    theme::Theme,
};

pub struct Composer {
    /// 요청 화면을 보고 있는가. 쓰던 글은 닫아도 남는다.
    pub open: bool,
    input: Entity<Input>,
    project: Option<SharedString>,
    /// 이번 일에서 뺀 폴더. 프로젝트의 폴더를 모두 쓰는 것이 기본이다.
    without: HashSet<SharedString>,
    agent: Option<SharedString>,
    choosing: bool,
    /// 계획을 먼저 보고 시작한다.
    review: bool,
    sending: bool,
    error: Option<SharedString>,
}

impl Composer {
    pub fn new(window: &mut Window, cx: &mut Context<Desk>) -> Self {
        let input = cx.new(|cx| Input::new("Describe the work. Say what it should do and how you will know it is done.", cx).page());
        cx.observe(&input, |_, _, cx| cx.notify()).detach();
        cx.subscribe_in(&input, window, |this, _, _: &Submitted, window, cx| this.start(window, cx)).detach();
        Self { open: false, input, project: None, without: HashSet::new(), agent: None, choosing: false, review: true, sending: false, error: None }
    }
}

impl Desk {
    pub fn composing(&self) -> bool {
        self.composer.open
    }

    pub fn compose_in(&mut self, project: SharedString, window: &mut Window, cx: &mut Context<Self>) {
        self.pick_project(project, cx);
        self.compose(window, cx);
    }

    pub fn compose(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.editor = None;
        self.composer.open = true;
        self.composer.input.focus_handle(cx).focus(window, cx);
        cx.notify();
    }

    pub fn leave_composer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.composer.open = false;
        self.composer.choosing = false;
        self.focus.focus(window, cx);
        cx.notify();
    }

    /// 고르지 않았거나 고른 것이 지워졌으면, 마지막으로 일을 맡긴 프로젝트.
    fn project<'a>(&self, works: &'a Works) -> Option<&'a Project> {
        let find = |id: &Option<SharedString>| works.projects.iter().find(|project| Some(&project.id) == id.as_ref());
        find(&self.composer.project).or_else(|| find(&works.first))
    }

    /// 이번 일에 쓸 폴더.
    fn used<'a>(&self, project: &'a Project) -> Vec<&'a Folder> {
        project.folders.iter().filter(|folder| !self.composer.without.contains(&folder.path)).collect()
    }

    /// 고르지 않았으면 쓸 수 있는 첫 에이전트.
    pub fn agent(&self) -> Option<SharedString> {
        let ready = |name: &SharedString| self.works.agents.iter().any(|agent| agent.ready && agent.name == *name);
        self.composer.agent.clone().filter(ready).or_else(|| self.works.agents.iter().find(|agent| agent.ready).map(|agent| agent.name.clone()))
    }

    pub fn pick_agent(&mut self, name: SharedString, cx: &mut Context<Self>) {
        self.composer.agent = Some(name);
        cx.notify();
    }

    fn start(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.composer.input.read(cx).text().trim().to_string();
        if text.is_empty() || self.composer.sending {
            return;
        }
        // 단추는 꺼져 있어도 키로는 보낼 수 있으므로, 못 보내는 까닭을 말한다.
        let project = self.project(&self.works).map(|project| (project.id.clone(), self.used(project).into_iter().map(|folder| folder.path.clone()).collect::<Vec<_>>()));
        let (project, folders, agent) = match (project, self.agent()) {
            (Some((_, folders)), _) if folders.is_empty() => return self.refuse("This project has no folder to work in. Add one to it first.", cx),
            (Some((project, folders)), Some(agent)) => (project, folders, agent),
            // 처음이면 프로젝트부터 만든다. 쓰던 글은 그대로 남는다.
            (None, _) if self.listed => return self.new_project(vec![], Next::Compose, window, cx),
            (None, _) => return self.refuse("Still opening. Try again in a moment.", cx),
            (_, None) => return self.refuse("No agent to give this to. Install Claude Code or Codex, then reopen the app.", cx),
        };
        self.composer.sending = true;
        self.composer.error = None;
        self.send(Command::Start { project, folders, agent, text, review: self.composer.review });
        cx.notify();
    }

    fn refuse(&mut self, why: &'static str, cx: &mut Context<Self>) {
        self.composer.error = Some(why.into());
        cx.notify();
    }

    fn pick_project(&mut self, project: SharedString, cx: &mut Context<Self>) {
        if self.composer.project.as_ref() != Some(&project) {
            self.composer.without.clear();
        }
        self.composer.project = Some(project);
        self.composer.choosing = false;
        self.composer.error = None;
        cx.notify();
    }

    pub fn started(&mut self, started: Started, window: &mut Window, cx: &mut Context<Self>) {
        self.composer.sending = false;
        if started.ok {
            self.composer.input.update(cx, |input, cx| input.set_text("", window, cx));
            self.leave_composer(window, cx);
        } else {
            self.composer.error = Some(started.note);
        }
        cx.notify();
    }

    pub fn composer(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let (project, agent) = (self.project(works), self.agent());
        let used = project.map_or(vec![], |project| self.used(project));
        // 프로젝트가 아직 없으면 누를 때 만들게 한다.
        let written = !self.composer.sending && !self.composer.input.read(cx).text().trim().is_empty();
        let ready = written && agent.is_some() && (project.is_none() || !used.is_empty());
        let picker = div()
            .relative()
            .child(
                button("project", theme)
                    .max_w(px(260.))
                    .child(icon(PROJECT, 15., 2., theme.muted))
                    .child(div().min_w_0().truncate().child(project.map_or("New project".into(), |project| project.name.clone())))
                    .child(icon(CHEVRON, 14., 2., theme.muted))
                    .on_click(cx.listener(|this, _, window, cx| {
                        if this.works.projects.is_empty() {
                            return this.new_project(vec![], Next::Compose, window, cx);
                        }
                        this.composer.choosing = !this.composer.choosing;
                        cx.notify();
                    })),
            )
            .when(self.composer.choosing, |this| this.child(deferred(self.projects(works, project, theme, cx))));
        // 폴더가 하나뿐이면 고를 것이 없다.
        let folders = project.filter(|project| project.folders.len() > 1).map(|project| {
            div().flex().flex_wrap().items_center().gap(px(6.)).pl(px(4.)).child(div().text_size(px(13.)).text_color(theme.muted).mr(px(2.)).child("Works in")).children(project.folders.iter().map(|folder| {
                let on = !self.composer.without.contains(&folder.path);
                let path = folder.path.clone();
                button(SharedString::from(format!("in/{path}")), theme)
                    .h(px(28.))
                    .max_w(px(240.))
                    .when(!on, |this| this.bg(gpui::transparent_black()).text_color(theme.faint).border_color(theme.line))
                    .child(icon(if on { CHECK } else { FOLDER }, 13., 2.4, if on { theme.ink } else { theme.faint }))
                    .child(div().min_w_0().truncate().child(folder.label.clone()))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if !this.composer.without.remove(&path) {
                            this.composer.without.insert(path.clone());
                        }
                        cx.notify();
                    }))
            }))
        });
        let agents = div().flex().gap(px(6.)).children(works.agents.iter().map(|one| {
            let on = agent.as_ref() == Some(&one.name);
            let name = one.name.clone();
            button(SharedString::from(format!("agent/{name}")), theme)
                .when(on, |this| this.border_color(theme.ink))
                .child(logo(&one.logo, 15.))
                .child(one.label.clone())
                .map(|this| {
                    if one.ready {
                        this.on_click(cx.listener(move |this, _, _, cx| this.pick_agent(name.clone(), cx)))
                    } else {
                        this.opacity(0.5).cursor_default().child(div().text_size(px(11.5)).text_color(theme.muted).child("not installed"))
                    }
                })
        }));
        let start = primary("start", ready, theme)
            .when(ready, |this| this.on_click(cx.listener(|this, _, window, cx| this.start(window, cx))))
            .child(if self.composer.sending { "Starting…" } else { "Start" });
        let review = self.composer.review;
        let line = || div().flex().items_start().gap(px(9.)).pl(px(4.)).text_size(px(13.)).line_height(px(19.5));
        div().id("composer").flex_1().min_h_0().overflow_y_scroll().flex().flex_col().items_center().px(px(32.)).child(
            div()
                .flex()
                .flex_col()
                .w_full()
                .max_w(px(680.))
                .my_auto()
                .py(px(32.))
                .gap(px(14.))
                .child(div().text_size(px(24.)).line_height(px(34.)).font_weight(FontWeight::SEMIBOLD).child("What should get done?"))
                .child(
                    floating(theme)
                        .rounded(px(16.))
                        .child(div().px(px(20.)).pt(px(16.)).pb(px(6.)).text_size(px(15.)).line_height(px(24.)).child(self.composer.input.clone()))
                        .child(div().flex().flex_wrap().items_center().gap(px(8.)).p(px(12.)).child(picker).child(agents).child(div().flex_1()).child(start)),
                )
                .children(folders)
                .children(self.composer.error.clone().map(|error| line().text_color(theme.fail).child(error)))
                .child(
                    line()
                        .id("review")
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.composer.review = !this.composer.review;
                            cx.notify();
                        }))
                        .child(
                            div()
                                .flex()
                                .flex_none()
                                .items_center()
                                .justify_center()
                                .size(px(15.))
                                .mt(px(2.))
                                .rounded(px(4.))
                                .border_1()
                                .border_color(if review { theme.ink } else { theme.faint })
                                .bg(if review { theme.ink } else { theme.panel })
                                .when(review, |this| this.child(icon(CHECK, 11., 3.4, theme.panel))),
                        )
                        .child("Show me the plan before starting"),
                )
                .child(line().text_color(theme.muted).child(div().flex_none().mt(px(2.)).child(icon(SHIELD, 15., 2., theme.muted))).child(div().flex_1().min_w_0().child(
                    "The agent edits files in these folders and runs commands through msh without asking first. It keeps working when you close the app.",
                ))),
        )
    }

    fn projects(&self, works: &Works, chosen: Option<&Project>, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        menu(theme)
            .absolute()
            .top(px(34.))
            .left(px(0.))
            .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                this.composer.choosing = false;
                cx.notify();
            }))
            .children(works.projects.iter().map(|project| {
                let id = project.id.clone();
                menu_item(project.id.clone(), chosen.is_some_and(|chosen| chosen.id == project.id), project.name.clone(), theme).on_click(cx.listener(move |this, _, _, cx| this.pick_project(id.clone(), cx)))
            }))
            .child(menu_rule(theme))
            .child(menu_item("new-project", false, "New project…", theme).on_click(cx.listener(|this, _, window, cx| {
                this.composer.choosing = false;
                this.new_project(vec![], Next::Compose, window, cx);
            })))
    }
}
