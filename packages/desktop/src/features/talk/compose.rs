//! 새 작업 요청: 어느 프로젝트의 어느 폴더에서(또는 폴더 없이), 누구에게, 어떤 스킬로, 무엇을 맡길지.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use gpui::{Context, Entity, Focusable, FontWeight, SharedString, Window, deferred, div, prelude::*, px};

use crate::{
    app::Desk,
    features::{
        projects::{Next, wire::{Folder, Project}},
        schedules,
        settings::wire::{Settings, Way},
        skills::wire::Skill,
        talk::{attach::{Attached, accept_pastes}, wire::{Command, Model, Started}},
    },
    keep::{REQUEST, Kept, Unsent},
    lib::{
        input::{Input, Submitted},
        parts::{BOOK, BOX, CHECK, CHEVRON, PLUS, PROJECT, check, chip, choice, dropdown, floating, icon, logo, menu, menu_item, menu_rule, primary},
        theme::Theme,
    },
    notify,
    screen::Screen,
    wire::Works,
};

const WORK_HINT: &str = word!("Describe the work. Say what it should do and how you will know it is done.");
const SKILL_HINT: &str = word!("Say what kind of work it is for, and what agents tend to get wrong. For example: how we write release notes.");

/// 고치는 예약에 붙인 파일의 이름. 쓰던 새 요청과 섞이지 않게 한다.
pub(super) const BOOKING: SharedString = SharedString::new_static("booking");

/// 폴더 없이 맡기겠다고 고른 것. 프로젝트의 id 자리에 둔다.
const LOOSE: SharedString = SharedString::new_static("");

/// 어디에서 일할까.
#[derive(Clone, Copy)]
enum Where<'a> {
    Project(&'a Project),
    Loose,
    /// 프로젝트가 하나도 없고 아직 고르지 않았다.
    Unset,
}

/// 펼쳐 놓은 목록.
#[derive(Clone, Copy, PartialEq)]
enum Choosing {
    Project,
    Folders,
    Agent,
    Skills,
    Apart,
    Limit,
}

pub struct Composer {
    /// 쓰던 글과 붙인 파일의 이름. 예약을 고칠 때는 BOOKING이다.
    key: SharedString,
    input: Entity<Input>,
    /// 고른 프로젝트의 id나 LOOSE
    project: Option<SharedString>,
    /// 이번 일에서 뺀 폴더. 프로젝트의 폴더를 모두 쓰는 것이 기본이다.
    without: HashSet<SharedString>,
    agent: Option<SharedString>,
    /// 에이전트마다 고른 모델. 없으면 에이전트의 설정을 따른다.
    models: BTreeMap<SharedString, SharedString>,
    choosing: Option<Choosing>,
    /// 이 일에 쓸 스킬. 어느 작업에 줄지는 리드가 정한다. 손대지 않았으면 프로젝트에 넣어 둔 것이다.
    skills: Option<BTreeSet<SharedString>>,
    /// 일이 아니라 새 스킬을 써 달라는 요청이다.
    teaching: bool,
    /// 내 폴더 대신 worktree에서 고친다. 손대지 않았으면 설정을 따른다.
    apart: Option<Way>,
    /// 계획을 먼저 보고 시작한다. 손대지 않았으면 설정을 따른다.
    review: Option<bool>,
    /// 웹에서 찾아보아도 된다. 손대지 않았으면 폴더 없이 하는 일에만 허락한다.
    web: Option<bool>,
    /// 비용이 이만큼(달러) 들면 멈춘다. 비용을 알려 주는 에이전트에게만 정한다.
    limit: Option<u32>,
    sending: bool,
    error: Option<SharedString>,
}

impl Composer {
    pub fn new(kept: &Kept, window: &mut Window, cx: &mut Context<Desk>) -> Self {
        Self::of(REQUEST, kept, window, cx)
    }

    fn of(key: SharedString, kept: &Kept, window: &mut Window, cx: &mut Context<Desk>) -> Self {
        let input = cx.new(|cx| Input::new(WORK_HINT, cx).page().files());
        cx.observe(&input, |_, _, cx| cx.notify()).detach();
        cx.subscribe_in(&input, window, |this, _, _: &Submitted, window, cx| this.start(window, cx)).detach();
        accept_pastes(key.clone(), &input, cx);
        if let Some(unsent) = kept.drafts.get(&key) {
            input.update(cx, |input, cx| input.set_text(&unsent.text, window, cx));
        }
        let Kept { project, agent, models, teaching, limit, .. } = kept.clone();
        Self { key, input, project, without: HashSet::new(), agent, models, choosing: None, skills: None, teaching, apart: None, review: None, web: None, limit, sending: false, error: None }
    }

    pub fn input(&self) -> &Entity<Input> {
        &self.input
    }

    /// 껐다 켜도 남길, 고른 것. 폴더와 스킬은 일마다 다르게 고르는 것이라 남기지 않는다.
    pub fn kept(&self) -> Kept {
        Kept { project: self.project.clone(), agent: self.agent.clone(), models: self.models.clone(), teaching: self.teaching, limit: self.limit, ..Kept::default() }
    }
}

impl Desk {
    pub fn composing(&self) -> bool {
        self.screens.holds(Screen::Compose)
    }

    pub fn compose_in(&mut self, project: SharedString, window: &mut Window, cx: &mut Context<Self>) {
        self.end_edit();
        self.pick_project(project, cx);
        self.compose(window, cx);
    }

    /// 예약을 요청 창에서 고친다. 쓰던 새 요청은 치워 두었다가 돌려놓는다.
    pub fn edit_schedule(&mut self, schedule: &schedules::wire::Schedule, window: &mut Window, cx: &mut Context<Self>) {
        self.end_edit();
        let files = schedule.files.iter().map(|file| file.path.clone()).collect::<Vec<_>>();
        let kept = Kept {
            project: Some(if schedule.project.is_empty() { LOOSE } else { schedule.project.clone() }),
            agent: Some(schedule.agent.clone()),
            models: schedule.model.iter().map(|model| (schedule.agent.clone(), model.clone())).collect(),
            limit: schedule.limit,
            drafts: BTreeMap::from([(BOOKING, Unsent { text: schedule.text.to_string(), files: files.clone() })]),
            ..Kept::default()
        };
        let used = |path: &SharedString| schedule.folders.iter().any(|folder| folder.path == *path);
        let without = self.works.projects.iter().find(|project| project.id == schedule.project).map(|project| project.folders.iter().map(|folder| folder.path.clone()).filter(|path| !used(path)).collect());
        let composer = Composer {
            without: without.unwrap_or_default(),
            skills: Some(schedule.skills.iter().cloned().collect()),
            apart: Some(schedule.apart),
            review: Some(schedule.review),
            web: Some(schedule.web),
            ..Composer::of(BOOKING, &kept, window, cx)
        };
        self.talk.aside = Some(std::mem::replace(&mut self.talk.composer, composer));
        self.talk.attached.insert(BOOKING, Attached::from(files));
        self.edit_time(schedule.id.clone(), schedule.draft.clone(), window, cx);
        self.ask_for(false, window, cx);
    }

    /// 고치던 예약을 버리고, 쓰던 새 요청으로 돌아온다.
    fn end_edit(&mut self) {
        if let Some(composer) = self.talk.aside.take() {
            self.talk.composer = composer;
            self.talk.attached.remove(&BOOKING);
            self.schedules.end_edit();
        }
    }

    /// 할 말을 대신 적어 둔다. 쓰던 글이 있으면 그 뒤에 붙인다.
    pub fn suggest(&mut self, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.talk.composer.input.update(cx, |input, cx| {
            let was = input.text().trim_end().to_string();
            if !was.contains(text) {
                input.rewrite(&if was.is_empty() { text.to_string() } else { format!("{was}\n\n{text}") }, window, cx);
            }
        });
    }

    pub fn compose(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.end_edit();
        self.ask_for(false, window, cx);
    }

    /// 쓰던 요청으로 돌아간다.
    pub fn compose_again(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.ask_for(self.talk.composer.teaching, window, cx);
    }

    /// teaching: 새 스킬을 써 달라고 한다.
    pub fn ask_for(&mut self, teaching: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.talk.composer.teaching = teaching;
        self.talk.composer.input.update(cx, |input, _| input.set_hint(if teaching { SKILL_HINT } else { WORK_HINT }));
        self.close_editor();
        self.screens.show(Screen::Compose);
        self.talk.composer.input.focus_handle(cx).focus(window, cx);
        cx.notify();
    }

    pub fn leave_composer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.screens.leave(Screen::Compose);
        self.talk.composer.choosing = None;
        self.end_edit();
        self.focus.focus(window, cx);
        cx.notify();
    }

    /// 고르지 않았거나 고른 것이 지워졌으면, 마지막으로 일을 맡긴 프로젝트. 스킬은 폴더를 읽고 쓰므로 폴더 없이는 맡기지 않는다.
    fn place<'a>(&self, works: &'a Works) -> Where<'a> {
        if self.talk.composer.project == Some(LOOSE) && !self.talk.composer.teaching {
            return Where::Loose;
        }
        let find = |id: &Option<SharedString>| works.projects.iter().find(|project| Some(&project.id) == id.as_ref());
        find(&self.talk.composer.project).or_else(|| find(&works.first)).map_or(Where::Unset, Where::Project)
    }

    fn project<'a>(&self, works: &'a Works) -> Option<&'a Project> {
        match self.place(works) {
            Where::Project(project) => Some(project),
            _ => None,
        }
    }

    /// 폴더 없이 하는 일인가. 프로젝트에 폴더가 없거나 이번에는 모두 뺐어도 그렇다.
    fn loose(&self, works: &Works) -> bool {
        !self.talk.composer.teaching
            && match self.place(works) {
                Where::Loose => true,
                Where::Project(project) => self.used(project).is_empty(),
                Where::Unset => false,
            }
    }

    fn web(&self) -> bool {
        !self.talk.composer.teaching && self.talk.composer.web.unwrap_or(self.loose(&self.works))
    }

    /// 이 프로젝트에 일을 맡길 때의 설정.
    fn settings(&self) -> &Settings {
        self.works.settings.of(self.project(&self.works).map(|project| &project.id))
    }

    /// 지금이 아니라 고른 때에 맡긴다. 새 스킬을 써 달라는 요청은 바로 맡긴다.
    fn timed(&self) -> bool {
        self.schedules.timed() && !self.talk.composer.teaching
    }

    fn apart(&self) -> Way {
        self.talk.composer.apart.unwrap_or(self.settings().apart)
    }

    /// 때가 됐을 때는 사용자가 없을 수 있어, 예약하는 일은 따로 켜야 계획을 먼저 보인다.
    fn review(&self) -> bool {
        self.talk.composer.review.unwrap_or(self.settings().review && !self.timed())
    }

    /// 이번 일에 쓸 폴더.
    fn used<'a>(&self, project: &'a Project) -> Vec<&'a Folder> {
        project.folders.iter().filter(|folder| !self.talk.composer.without.contains(&folder.path)).collect()
    }

    /// 고르지 않았으면 쓸 수 있는 첫 에이전트.
    pub fn agent(&self) -> Option<SharedString> {
        let ready = |name: &SharedString| self.works.agents.iter().any(|agent| agent.ready && agent.name == *name);
        self.talk.composer.agent.clone().filter(ready).or_else(|| self.works.agents.iter().find(|agent| agent.ready).map(|agent| agent.name.clone()))
    }

    pub fn pick_agent(&mut self, name: SharedString, cx: &mut Context<Self>) {
        self.talk.composer.agent = Some(name);
        cx.notify();
    }

    /// 이 에이전트에게 고른 모델. 그새 쓸 수 없게 된 것은 고르지 않은 것과 같다.
    fn model(&self) -> Option<&Model> {
        let name = self.agent()?;
        let id = self.talk.composer.models.get(&name)?;
        self.works.agents.iter().find(|agent| agent.name == name)?.models.iter().find(|model| model.id == *id)
    }

    /// 고른 에이전트에게 정할 수 있는 비용 상한. 비용을 알려 주지 않는 에이전트면 비어 있다.
    fn limits(&self) -> &[u32] {
        let name = self.agent();
        self.works.agents.iter().find(|agent| Some(&agent.name) == name.as_ref()).map_or(&[], |agent| &agent.limits)
    }

    fn limit(&self) -> Option<u32> {
        self.talk.composer.limit.filter(|_| !self.limits().is_empty())
    }

    fn start(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.talk.composer.input.read(cx).text().trim().to_string();
        if text.is_empty() || self.talk.composer.sending || self.lost_files(&self.talk.composer.key.clone(), cx) {
            return;
        }
        // 모르는 채로 보내면 고른 모델이 빠지거나, 따로 고칠 폴더를 바로 고친다.
        if !self.works.known {
            return self.refuse(say!("Still opening. Try again in a moment."), cx);
        }
        // 단추는 꺼져 있어도 키로는 보낼 수 있으므로, 못 보내는 까닭을 말한다.
        let teaching = self.talk.composer.teaching;
        let (project, folders) = match self.place(&self.works) {
            Where::Loose => (None, vec![]),
            Where::Project(project) => (Some(project.id.clone()), self.used(project).into_iter().map(|folder| folder.path.clone()).collect::<Vec<_>>()),
            // 처음이면 어디에서 할지부터 고른다. 쓰던 글은 그대로 남는다.
            Where::Unset if teaching => return self.new_project(vec![], Next::Compose, window, cx),
            Where::Unset => return self.unfold_menu(Choosing::Project, cx),
        };
        if teaching && folders.is_empty() {
            return self.refuse(say!("This project has no folder to work in. Add one to it first."), cx);
        }
        let Some(agent) = self.agent() else {
            return self.refuse(say!("No agent to give this to. Install Claude Code or Codex, then reopen the app."), cx);
        };
        let when = match self.chosen_time().filter(|_| !teaching) {
            Some(Err(why)) => return self.refuse(why, cx),
            Some(Ok(when)) => Some(when),
            None => None,
        };
        self.talk.composer.sending = true;
        self.talk.composer.error = None;
        let (model, files) = (self.model().map(|model| model.id.clone()), self.unsent_files(&self.talk.composer.key).to_vec());
        let (apart, review, web) = (if teaching { Way::Off } else { self.apart() }, self.review() && !teaching, self.web());
        let limit = self.limit();
        let skills = if teaching { vec![] } else { self.chosen_skills() };
        match when {
            Some(when) => self.send(schedules::wire::Command::Book { id: self.schedules.editing().cloned(), when, project, folders, agent, model, text, files, apart, review, skills, web, limit }),
            None => self.send(Command::Start { project, folders, agent, model, text, files, apart, review, skills, web, limit, makes: teaching.then_some("skill") }),
        }
        cx.notify();
    }

    /// 이 일에 쓸 수 있는 스킬. 어느 폴더에서 시작하는지에 달렸다.
    fn usable<'a>(&self, works: &'a Works) -> Vec<&'a Skill> {
        let project = self.project(works);
        let folder = project.and_then(|project| self.used(project).first().map(|folder| &folder.path));
        works.shelf.usable(project.map(|project| &project.id), folder)
    }

    /// 쓸 수 있는 것만. 고른 뒤에 지우거나 프로젝트를 바꿨을 수 있다.
    fn chosen_skills(&self) -> Vec<SharedString> {
        let project = self.project(&self.works).map(|project| &project.id);
        let on = |skill: &&Skill| match &self.talk.composer.skills {
            Some(skills) => skills.contains(&skill.name),
            None => skill.own || project.is_some_and(|project| skill.picked.contains(project)),
        };
        self.usable(&self.works).into_iter().filter(on).map(|skill| skill.name.clone()).collect()
    }

    /// 이 일의 프로젝트의 스킬을 본다. 폴더 없이 하는 일이면 전역 스킬을 본다.
    fn see_skills(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match self.project(&self.works).map(|project| project.id.clone()) {
            Some(project) => self.open_binder(project, None, window, cx),
            None => self.open_settings(window, cx),
        }
    }

    fn unfold_menu(&mut self, which: Choosing, cx: &mut Context<Self>) {
        self.talk.composer.choosing = Some(which);
        cx.notify();
    }

    fn refuse(&mut self, why: impl Into<SharedString>, cx: &mut Context<Self>) {
        self.talk.composer.error = Some(why.into());
        cx.notify();
    }

    pub fn pick_project(&mut self, project: SharedString, cx: &mut Context<Self>) {
        if self.talk.composer.project.as_ref() != Some(&project) {
            self.talk.composer.without.clear();
            self.talk.composer.web = None;
        }
        self.talk.composer.project = Some(project);
        self.talk.composer.choosing = None;
        self.talk.composer.error = None;
        cx.notify();
    }

    pub fn started(&mut self, started: Started, window: &mut Window, cx: &mut Context<Self>) {
        if !started.ok {
            return self.not_sent(started.note, cx);
        }
        self.sent_away(window, cx);
        self.leave_schedule();
        self.leave_binder();
    }

    /// 요청을 맡기거나 예약했다. 창을 비우고 닫는다.
    pub fn sent_away(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        notify::ask();
        let composer = &mut self.talk.composer;
        composer.sending = false;
        composer.skills = None;
        composer.web = None;
        (composer.apart, composer.review) = (None, None);
        let (key, input) = (composer.key.clone(), composer.input.clone());
        self.take_files(&key);
        input.update(cx, |input, cx| input.set_text("", window, cx));
        self.schedules.restart();
        self.leave_composer(window, cx);
    }

    pub fn not_sent(&mut self, why: SharedString, cx: &mut Context<Self>) {
        self.talk.composer.sending = false;
        self.refuse(why, cx);
    }

    pub fn composer(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let key = &self.talk.composer.key;
        let (place, project, agent) = (self.place(works), self.project(works), self.agent());
        let used = project.map_or(vec![], |project| self.used(project));
        // 어디에서 할지 아직 고르지 않았으면 누를 때 고르게 한다.
        let written = !self.talk.composer.sending && !self.talk.composer.input.read(cx).text().trim().is_empty();
        let ready = written && agent.is_some() && (!self.talk.composer.teaching || project.is_none() || !used.is_empty());
        // 펼친 목록의 단추를 누르면 목록 밖을 누른 것이라 접힌다. 단추까지 받으면 다시 펼쳐진다.
        let open = |which| self.talk.composer.choosing == Some(which);
        let (sign, called): (_, SharedString) = match place {
            Where::Project(project) => (PROJECT, project.name.clone()),
            Where::Loose => (BOX, say!("No folder").into()),
            Where::Unset if self.talk.composer.teaching => (PROJECT, say!("New project").into()),
            Where::Unset => (PROJECT, say!("Choose where").into()),
        };
        let picker = div()
            .relative()
            .child(
                chip("project", theme)
                    .max_w(px(260.))
                    .child(icon(sign, 16., 1.8, theme.muted))
                    .child(div().min_w_0().truncate().child(called))
                    .child(icon(CHEVRON, 14., 2., theme.muted))
                    .when(!open(Choosing::Project), |this| {
                        this.on_click(cx.listener(|this, _, window, cx| {
                            if this.works.projects.is_empty() && this.talk.composer.teaching {
                                return this.new_project(vec![], Next::Compose, window, cx);
                            }
                            this.unfold_menu(Choosing::Project, cx);
                        }))
                    }),
            )
            .when(open(Choosing::Project), |this| this.child(deferred(self.places(works, place, theme, cx))));
        // 새 스킬은 폴더를 읽고 써야 해서, 폴더가 하나뿐이면 고를 것이 없다.
        let folders = project.filter(|project| project.folders.len() > self.talk.composer.teaching as usize).map(|project| {
            let names = used.iter().map(|folder| folder.label.as_ref()).collect::<Vec<_>>().join(", ");
            let label = if used.is_empty() { say!("No folder").to_string() } else { names };
            div()
                .relative()
                .child(
                    chip("folders", theme)
                        .h(px(28.))
                        .max_w(px(260.))
                        .text_color(if used.is_empty() && self.talk.composer.teaching { theme.fail } else { theme.muted })
                        .child(div().min_w_0().truncate().child(label))
                        .child(icon(CHEVRON, 14., 2., theme.faint))
                        .when(!open(Choosing::Folders), |this| this.on_click(cx.listener(|this, _, _, cx| this.unfold_menu(Choosing::Folders, cx)))),
                )
                .when(open(Choosing::Folders), |this| this.child(deferred(self.folder_menu(project, theme, cx))))
        });
        let chosen = self.chosen_skills();
        let skills = div()
            .relative()
            .child(
                chip("choose-skills", theme)
                    .max_w(px(220.))
                    .when(!chosen.is_empty(), |this| this.font_weight(FontWeight::MEDIUM))
                    .child(icon(BOOK, 16., 1.8, theme.muted))
                    .child(div().min_w_0().truncate().child(match &chosen[..] {
                        [] => say!("Skills").into(),
                        [one] => one.clone(),
                        many => say!("{n} skills", n = many.len()).into(),
                    }))
                    .child(icon(CHEVRON, 14., 2., theme.muted))
                    .when(!open(Choosing::Skills), |this| {
                        this.on_click(cx.listener(|this, _, window, cx| {
                            if this.usable(&this.works).is_empty() {
                                return this.see_skills(window, cx);
                            }
                            this.unfold_menu(Choosing::Skills, cx);
                        }))
                    }),
            )
            .when(open(Choosing::Skills), |this| this.child(deferred(self.skill_menu(&self.usable(works), &chosen, theme, cx))));
        let doer = agent.as_ref().and_then(|name| works.agents.iter().find(|one| one.name == *name));
        let agents = div()
            .relative()
            .child(
                chip("agent", theme)
                    .max_w(px(260.))
                    .children(doer.map(|one| logo(&one.logo, 16.)))
                    .child(doer.map_or_else(|| if works.known { say!("No agent").into() } else { "…".into() }, |one| one.label.clone()))
                    .children(self.model().map(|model| div().min_w_0().truncate().text_color(theme.muted).child(model.label.clone())))
                    .child(icon(CHEVRON, 14., 2., theme.muted))
                    .when(works.known && !open(Choosing::Agent), |this| this.on_click(cx.listener(|this, _, _, cx| this.unfold_menu(Choosing::Agent, cx)))),
            )
            .when(open(Choosing::Agent), |this| this.child(deferred(self.agent_menu(works, agent.as_ref(), theme, cx))));
        let start = primary("start", ready, theme)
            .when(ready, |this| this.on_click(cx.listener(|this, _, window, cx| this.start(window, cx))))
            .h(px(34.))
            .px(px(18.))
            .rounded(px(12.))
            .child(match (self.talk.composer.sending, self.timed(), self.schedules.editing().is_some()) {
                (true, false, _) => say!("Starting…"),
                (false, false, _) => say!("Start"),
                (_, true, true) => say!("Save"),
                (_, true, false) => say!("Schedule"),
            });
        let teaching = self.talk.composer.teaching;
        let line = || div().flex().items_start().gap(px(9.)).pl(px(4.)).text_size(px(13.)).line_height(px(19.5));
        // 사본을 만들 수 없는 폴더만 쓰면 고를 것이 없다. 아직 모르면 만들 수 있는 것으로 보인다. 그동안에는 보낼 수 없다.
        let (copied, direct): (Vec<&Folder>, Vec<&Folder>) = used.iter().partition(|folder| folder.apart || !works.known);
        let apart = if copied.is_empty() || teaching { Way::Off } else { self.apart() };
        let place = (!copied.is_empty() && !teaching).then(|| self.apart_chip(copied.len() > 1, open(Choosing::Apart), theme, cx).into_any_element());
        let option = |id: &'static str, on: bool, text: &'static str, flip: fn(&mut Self)| {
            let press = cx.listener(move |this: &mut Self, _: &gpui::ClickEvent, _, cx| {
                flip(this);
                cx.notify();
            });
            line().id(id).cursor_pointer().on_click(press).child(check(on, theme).mt(px(2.))).child(text)
        };
        let direct = (apart == Way::On && !direct.is_empty()).then(|| {
            let names = direct.iter().map(|folder| folder.label.as_ref()).collect::<Vec<_>>().join(", ");
            let text = if direct.len() == 1 { say!("{folder} has no Git commits, so files there change right away.", folder = names) } else { say!("{folders} have no Git commits, so files there change right away.", folders = names) };
            line().text_size(px(12.5)).text_color(theme.muted).child(text)
        });
        let options = div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap_x(px(18.))
            .gap_y(px(8.))
            .min_h(px(28.))
            .text_color(theme.muted)
            .children(place)
            .when(!teaching, |this| {
                this.child(option("review", self.review(), say!("Show me the plan before starting"), |this| {
                    let on = !this.review();
                    this.talk.composer.review = Some(on);
                }))
                .child(option("web", self.web(), say!("Let it look things up on the web"), |this| this.talk.composer.web = Some(!this.web())))
            })
            .children((!self.limits().is_empty()).then(|| self.limit_chip(open(Choosing::Limit), theme, cx)))
            .child(div().flex_1())
            .children(folders);
        div().id("composer").flex_1().min_h_0().overflow_y_scroll().flex().flex_col().items_center().px(px(32.)).child(
            div()
                .flex()
                .flex_col()
                .w_full()
                .max_w(px(700.))
                .my_auto()
                .py(px(32.))
                .gap(px(14.))
                .child(div().px(px(4.)).text_size(px(26.)).line_height(px(36.)).font_weight(FontWeight::SEMIBOLD).child(if teaching { say!("What should the new skill teach?") } else if self.schedules.editing().is_some() { say!("Edit schedule") } else { say!("What should get done?") }))
                .child(
                    self.catch(floating(theme), key, theme, cx)
                        .rounded(px(20.))
                        .child(div().px(px(22.)).pt(px(20.)).pb(px(6.)).text_size(px(15.5)).line_height(px(26.)).child(self.talk.composer.input.clone()))
                        .children(self.attached(key, theme, cx).map(|files| files.px(px(22.)).pt(px(8.)).pb(px(4.))))
                        .child(div().flex().flex_wrap().items_center().gap(px(2.)).p(px(12.)).child(self.clip(key, theme, cx).size(px(32.)).rounded(px(9.))).child(picker).child(agents).when(!teaching, |this| this.child(skills)).child(div().flex_1()).when(!teaching, |this| this.child(self.time_chip(works, theme, cx))).child(start)),
                )
                .children(self.talk.composer.error.clone().map(|error| line().text_color(theme.fail).child(error)))
                .child(options)
                .children(direct)
                .when(self.timed(), |this| this.child(line().text_size(px(12.5)).text_color(theme.muted).child(div().flex_1().min_w_0().child(schedules::promise()))))
                .child(line().text_size(px(12.5)).text_color(theme.faint).child(div().flex_1().min_w_0().child(
                    if teaching {
                        say!("The agent reads these folders and writes a draft. No agent uses it until you read it and save it.")
                    } else if self.loose(works) {
                        say!("The app keeps the files this makes. Look at them when it is done, then save them where you want. The agent runs commands through msh without asking first, and keeps working when you close the app.")
                    } else if apart == Way::Auto {
                        say!("The agent works in these folders, or in a worktree if it decides to make one, and runs commands through msh without asking first. It keeps working when you close the app.")
                    } else if apart == Way::On {
                        say!("The agent works in a separate worktree and runs commands through msh without asking first. It keeps working when you close the app.")
                    } else {
                        say!("The agent edits files in these folders and runs commands through msh without asking first. It keeps working when you close the app.")
                    },
                ))),
        )
    }

    /// 내 폴더를 바로 고칠지 worktree에서 고칠지. several: worktree를 만들 수 있는 폴더가 여럿이다.
    fn apart_chip(&self, several: bool, open: bool, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let called = |way| match way {
            Way::Auto => say!("Agent decides on a worktree"),
            Way::On => say!("Uses a worktree"),
            Way::Off => say!("Changes my folder directly"),
        };
        let about = |way| match (way, self.settings().confirm, several) {
            (Way::Auto, ..) => say!("When the agent decides, it works in your folder for questions and small changes, and makes a worktree for large ones."),
            (Way::On, true, true) => say!("Keep my folders as they are until I apply the result"),
            (Way::On, true, false) => say!("Keep my folder as it is until I apply the result"),
            (Way::On, false, true) => say!("Keep my folders as they are until the work is done, then apply the result"),
            (Way::On, false, false) => say!("Keep my folder as it is until the work is done, then apply the result"),
            (Way::Off, ..) => say!("Changes show up in your folder as they are made."),
        };
        div()
            .relative()
            .child(
                chip("apart", theme)
                    .h(px(28.))
                    .mx(px(-5.))
                    .child(called(self.apart()))
                    .child(icon(CHEVRON, 14., 2., theme.faint))
                    .when(!open, |this| this.on_click(cx.listener(|this, _, _, cx| this.unfold_menu(Choosing::Apart, cx)))),
            )
            .when(open, |this| {
                let rows = [Way::Auto, Way::On, Way::Off].into_iter().enumerate().map(|(n, way)| {
                    let on = self.apart() == way;
                    menu_item(("apart", n), theme)
                        .items_start()
                        .whitespace_normal()
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .line_height(px(18.))
                                .child(div().text_color(theme.ink).when(on, |this| this.font_weight(FontWeight::SEMIBOLD)).child(called(way)))
                                .child(div().text_size(px(12.)).text_color(theme.muted).child(about(way))),
                        )
                        .when(on, |this| this.child(icon(CHECK, 14., 2.4, theme.ink).mt(px(2.))))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.talk.composer.apart = Some(way);
                            this.talk.composer.choosing = None;
                            cx.notify();
                        }))
                }).collect::<Vec<_>>();
                this.child(deferred(menu("apart-menu", theme).absolute().bottom(px(32.)).left(px(-5.)).w(px(330.)).on_mouse_down_out(Self::closing(cx)).children(rows)))
            })
    }

    /// 얼마가 들면 멈출지 고르는 단추. 정하지 않은 것이 기본이라 눈에 띄지 않게 둔다.
    fn limit_chip(&self, open: bool, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let label: SharedString = self.limit().map_or(say!("No cost limit").into(), |limit| say!("Stop at {limit}", limit = format!("${limit}")).into());
        let pick = |limit: Option<u32>, text: SharedString, cx: &mut Context<Self>| {
            choice(SharedString::from(format!("limit/{}", limit.unwrap_or_default())), self.limit() == limit, text, theme).on_click(cx.listener(move |this, _, _, cx| {
                this.talk.composer.limit = limit;
                this.talk.composer.choosing = None;
                cx.notify();
            }))
        };
        div()
            .relative()
            .child(
                chip("limit", theme)
                    .h(px(28.))
                    .mx(px(-5.))
                    .child(label)
                    .child(icon(CHEVRON, 14., 2., theme.faint))
                    .when(!open, |this| this.on_click(cx.listener(|this, _, _, cx| this.unfold_menu(Choosing::Limit, cx)))),
            )
            .when(open, |this| {
                let first = pick(None, say!("No cost limit").into(), cx);
                let rows: Vec<_> = self.limits().iter().map(|limit| pick(Some(*limit), format!("${limit}").into(), cx)).collect();
                let about = div().px(px(10.)).pt(px(5.)).pb(px(6.)).text_size(px(12.)).line_height(px(17.)).whitespace_normal().text_color(theme.muted).child(say!("The agent stops when it has used this much, and you decide whether it goes on. Counted at API prices, also on a subscription."));
                this.child(deferred(menu("limit-menu", theme).absolute().bottom(px(32.)).left(px(-5.)).w(px(270.)).on_mouse_down_out(Self::closing(cx)).child(about).child(first).children(rows)))
            })
    }

    /// 목록 밖을 누르면 접는다.
    fn closing(cx: &mut Context<Self>) -> impl Fn(&gpui::MouseDownEvent, &mut Window, &mut gpui::App) + 'static {
        cx.listener(|this, _, _, cx| {
            this.talk.composer.choosing = None;
            cx.notify();
        })
    }

    /// 이번 일에서 쓸 폴더. 여럿을 고르므로 눌러도 접히지 않는다.
    fn folder_menu(&self, project: &Project, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        menu("folder-menu", theme)
            .absolute()
            .top(px(32.))
            .right(px(0.))
            .on_mouse_down_out(Self::closing(cx))
            .child(div().px(px(10.)).pt(px(5.)).pb(px(3.)).text_size(px(12.)).text_color(theme.faint).child(say!("Works in")))
            .children(project.folders.iter().map(|folder| {
                let path = folder.path.clone();
                menu_item(SharedString::from(format!("in/{path}")), theme)
                    .child(check(!self.talk.composer.without.contains(&path), theme))
                    .child(div().flex_1().min_w_0().truncate().child(folder.label.clone()))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if !this.talk.composer.without.remove(&path) {
                            this.talk.composer.without.insert(path.clone());
                        }
                        cx.notify();
                    }))
            }))
    }

    /// 어디에서 할까: 폴더 없이, 프로젝트 가운데 하나, 새 프로젝트.
    fn places(&self, works: &Works, chosen: Where, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let row = |id: SharedString, sign: &'static str, name: SharedString, about: SharedString, on: bool| {
            menu_item(id, theme)
                .items_start()
                .gap(px(10.))
                .child(icon(sign, 15., 1.8, theme.muted).mt(px(2.)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .line_height(px(18.))
                        .child(div().truncate().when(on, |this| this.font_weight(FontWeight::SEMIBOLD)).child(name))
                        .when(!about.is_empty(), |this| this.child(div().truncate().text_size(px(12.)).text_color(theme.muted).child(about))),
                )
                .when(on, |this| this.child(icon(CHECK, 14., 2.4, theme.ink).mt(px(2.))))
        };
        let loose = (!self.talk.composer.teaching).then(|| {
            row("no-folder".into(), BOX, say!("No folder").into(), say!("For research, writing and making documents").into(), matches!(chosen, Where::Loose))
                .on_click(cx.listener(|this, _, _, cx| this.pick_project(LOOSE, cx)))
        });
        let projects = works.projects.iter().map(|project| {
            let id = project.id.clone();
            let folders = project.folders.iter().map(|folder| folder.label.as_ref()).collect::<Vec<_>>().join(", ");
            let on = matches!(chosen, Where::Project(chosen) if chosen.id == project.id);
            row(format!("at/{id}").into(), PROJECT, project.name.clone(), folders.into(), on).on_click(cx.listener(move |this, _, _, cx| this.pick_project(id.clone(), cx)))
        }).collect::<Vec<_>>();
        dropdown("projects", theme)
            .w(px(300.))
            .on_mouse_down_out(Self::closing(cx))
            .when(loose.is_some(), |this| this.children(loose).child(menu_rule(theme)))
            .when(!works.projects.is_empty(), |this| this.child(div().id("project-list").max_h(px(300.)).overflow_y_scroll().children(projects)).child(menu_rule(theme)))
            .child(row("new-project".into(), PLUS, say!("New project…").into(), say!("Choose the folders to work in").into(), false).on_click(cx.listener(|this, _, window, cx| {
                this.talk.composer.choosing = None;
                this.new_project(vec![], Next::Compose, window, cx);
            })))
    }

    /// 에이전트와 그 모델을 한 번에 고른다.
    fn agent_menu(&self, works: &Works, chosen: Option<&SharedString>, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let several = works.agents.iter().filter(|one| one.ready).count() > 1;
        let model = self.model().map(|model| model.id.clone());
        let sections = works.agents.iter().enumerate().map(|(i, one)| {
            let name = one.name.clone();
            let head = |note: Option<&'static str>| div().flex().items_center().gap(px(8.)).px(px(10.)).py(px(6.)).text_size(px(13.)).text_color(theme.muted).child(logo(&one.logo, 14.)).child(div().flex_1().child(one.label.clone())).children(note);
            let pick = |id: Option<SharedString>, text: SharedString| {
                let on = chosen == Some(&name) && model == id;
                let (name, row) = (name.clone(), format!("model/{name}/{}", id.as_deref().unwrap_or_default()));
                choice(SharedString::from(row), on, text, theme).on_click(cx.listener(move |this, _, _, cx| {
                    match &id {
                        Some(id) => this.talk.composer.models.insert(name.clone(), id.clone()),
                        None => this.talk.composer.models.remove(&name),
                    };
                    this.talk.composer.choosing = None;
                    this.pick_agent(name.clone(), cx);
                }))
            };
            let models = [(None, say!("As in my settings").into())].into_iter().chain(one.models.iter().map(|model| (Some(model.id.clone()), model.label.clone())));
            let rows: Vec<_> = models.filter(|_| one.ready).map(|(id, text)| pick(id, text)).collect();
            div()
                .when(i > 0, |this| this.child(menu_rule(theme)))
                .when(several || !one.ready, |this| this.child(head((!one.ready).then(|| say!("not installed")))))
                .children(rows)
        }).collect::<Vec<_>>();
        dropdown("agent-menu", theme).max_h(px(420.)).overflow_y_scroll().on_mouse_down_out(Self::closing(cx)).children(sections)
    }

    fn skill_menu(&self, usable: &[&Skill], chosen: &[SharedString], theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        dropdown("skill-menu", theme)
            .w(px(360.))
            .on_mouse_down_out(Self::closing(cx))
            .child(div().px(px(10.)).pt(px(5.)).pb(px(6.)).text_size(px(12.)).line_height(px(17.)).text_color(theme.muted).child(say!("The ones you check are always used. Agents may use the others too, where one helps.")))
            .child(div().id("skill-list").max_h(px(230.)).overflow_y_scroll().children(usable.iter().map(|skill| {
                let name = skill.name.clone();
                menu_item(SharedString::from(format!("skill/{name}")), theme)
                    .child(check(chosen.contains(&name), theme))
                    .child(div().flex_none().max_w(px(170.)).truncate().child(name.clone()))
                    .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(theme.muted).child(skill.about.clone()))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let mut skills: BTreeSet<_> = this.chosen_skills().into_iter().collect();
                        if !skills.remove(&name) {
                            skills.insert(name.clone());
                        }
                        this.talk.composer.skills = Some(skills);
                        cx.notify();
                    }))
            })))
            .child(menu_rule(theme))
            .child(menu_item("more-skills", theme).child(say!("Manage skills…")).on_click(cx.listener(|this, _, window, cx| {
                this.talk.composer.choosing = None;
                this.see_skills(window, cx);
            })))
    }
}
