//! 새 작업 요청: 어느 폴더에서, 누구에게, 무엇을 맡길지.

use gpui::{Context, Entity, Focusable, FontWeight, PathPromptOptions, SharedString, Window, deferred, div, prelude::*, px};

use crate::{
    app::Desk,
    input::{Input, Submitted},
    parts::{CHECK, CHEVRON, FOLDER, SHIELD, button, floating, icon, logo, primary},
    scene::{Command, Folder, Started, Works},
    theme::Theme,
};

pub struct Composer {
    /// 요청 화면을 보고 있는가. 쓰던 글은 닫아도 남는다.
    pub open: bool,
    input: Entity<Input>,
    folder: Option<Folder>,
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
        cx.subscribe_in(&input, window, |this, _, _: &Submitted, _, cx| this.start(cx)).detach();
        Self { open: false, input, folder: None, agent: None, choosing: false, review: true, sending: false, error: None }
    }
}

impl Desk {
    pub fn composing(&self) -> bool {
        self.composer.open
    }

    pub fn compose(&mut self, window: &mut Window, cx: &mut Context<Self>) {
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

    /// 고르지 않았으면 가장 최근에 쓴 폴더.
    fn folder(&self) -> Option<Folder> {
        self.composer.folder.clone().or_else(|| self.works.folders.first().cloned())
    }

    /// 고르지 않았으면 쓸 수 있는 첫 에이전트.
    fn agent(&self) -> Option<SharedString> {
        let ready = |name: &SharedString| self.works.agents.iter().any(|agent| agent.ready && agent.name == *name);
        self.composer.agent.clone().filter(ready).or_else(|| self.works.agents.iter().find(|agent| agent.ready).map(|agent| agent.name.clone()))
    }

    fn start(&mut self, cx: &mut Context<Self>) {
        let text = self.composer.input.read(cx).text().trim().to_string();
        if text.is_empty() || self.composer.sending {
            return;
        }
        // 단추는 꺼져 있어도 키로는 보낼 수 있으므로, 못 보내는 까닭을 말한다.
        let (folder, agent) = match (self.folder(), self.agent()) {
            (Some(folder), Some(agent)) => (folder, agent),
            (None, _) => return self.refuse(if self.listed { "Choose a folder first." } else { "Still opening. Try again in a moment." }, cx),
            (_, None) => return self.refuse("No agent to give this to. Install Claude Code or Codex, then reopen the app.", cx),
        };
        self.composer.sending = true;
        self.composer.error = None;
        self.send(Command::Start { cwd: folder.path, agent, text, review: self.composer.review });
        cx.notify();
    }

    fn refuse(&mut self, why: &'static str, cx: &mut Context<Self>) {
        self.composer.error = Some(why.into());
        cx.notify();
    }

    fn pick_folder(&mut self, folder: Folder, cx: &mut Context<Self>) {
        self.composer.folder = Some(folder);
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

    fn choose_folder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.composer.choosing = false;
        let chosen = cx.prompt_for_paths(PathPromptOptions { files: false, directories: true, multiple: false, prompt: Some("Choose".into()) });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = chosen.await else { return };
            let Some(path) = paths.into_iter().next() else { return };
            this.update(cx, |this, cx| {
                let label = path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned().into();
                this.pick_folder(Folder { path: path.to_string_lossy().into_owned().into(), label }, cx);
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    pub fn composer(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let (folder, agent) = (self.folder(), self.agent());
        let ready = folder.is_some() && agent.is_some() && !self.composer.sending && !self.composer.input.read(cx).text().trim().is_empty();
        let picker = div()
            .relative()
            .child(
                button("folder", theme)
                    .max_w(px(260.))
                    .child(icon(FOLDER, 15., 2., theme.muted))
                    .child(div().min_w_0().truncate().child(folder.as_ref().map_or("Choose a folder".into(), |folder| folder.label.clone())))
                    .child(icon(CHEVRON, 14., 2., theme.muted))
                    .on_click(cx.listener(|this, _, window, cx| {
                        if this.works.folders.is_empty() {
                            return this.choose_folder(window, cx);
                        }
                        this.composer.choosing = !this.composer.choosing;
                        cx.notify();
                    })),
            )
            .when(self.composer.choosing, |this| this.child(deferred(self.folders(works, folder.as_ref(), theme, cx))));
        let agents = div().flex().gap(px(6.)).children(works.agents.iter().map(|one| {
            let on = agent.as_ref() == Some(&one.name);
            let name = one.name.clone();
            button(SharedString::from(format!("agent/{name}")), theme)
                .when(on, |this| this.border_color(theme.ink))
                .child(logo(&one.logo, 15.))
                .child(one.label.clone())
                .map(|this| {
                    if one.ready {
                        this.on_click(cx.listener(move |this, _, _, cx| {
                            this.composer.agent = Some(name.clone());
                            cx.notify();
                        }))
                    } else {
                        this.opacity(0.5).cursor_default().child(div().text_size(px(11.5)).text_color(theme.muted).child("not installed"))
                    }
                })
        }));
        let start = primary("start", ready, theme)
            .when(ready, |this| this.on_click(cx.listener(|this, _, _, cx| this.start(cx))))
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
                    "The agent edits files in this folder and runs commands through msh without asking first. It keeps working when you close the app.",
                ))),
        )
    }

    fn folders(&self, works: &Works, chosen: Option<&Folder>, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let hover = theme.sunken;
        let item = |id: SharedString| div().id(id).px(px(10.)).py(px(6.)).rounded(px(6.)).text_size(px(13.)).whitespace_nowrap().cursor_pointer().hover(move |style| style.bg(hover));
        div()
            .absolute()
            .top(px(34.))
            .left(px(0.))
            .min_w(px(240.))
            .p(px(4.))
            .rounded(px(10.))
            .border_1()
            .border_color(theme.line)
            .bg(theme.panel)
            .shadow_lg()
            .occlude()
            .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                this.composer.choosing = false;
                cx.notify();
            }))
            .children(works.folders.iter().take(10).map(|folder| {
                let pick = folder.clone();
                item(folder.path.clone())
                    .when(chosen.is_some_and(|chosen| chosen.path == folder.path), |this| this.font_weight(FontWeight::SEMIBOLD))
                    .child(folder.label.clone())
                    .on_click(cx.listener(move |this, _, _, cx| this.pick_folder(pick.clone(), cx)))
            }))
            .child(div().h(px(1.)).my(px(4.)).bg(theme.line))
            .child(item("other".into()).child("Choose another folder…").on_click(cx.listener(|this, _, window, cx| this.choose_folder(window, cx))))
    }
}
