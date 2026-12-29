//! 스킬 화면. 원본은 공통 자리(.agents/skills)에 한 벌만 두고 모든 에이전트가 함께 쓴다.
//! 여기서 무엇이 어디에 있는지 보고, 흩어진 것을 확인하고 모으고, 새로 쓰거나 에이전트가 쓴 초안을 읽고 저장한다.

use std::{collections::HashMap, path::Path};

use gpui::{Context, Div, Entity, Focusable, FontWeight, SharedString, Stateful, Window, deferred, div, prelude::*, px};

use crate::{
    app::Desk,
    input::Input,
    parts::{CHEVRON, CLOSE, PLUS, button, check, floating, heading, icon, dropdown, menu_item, plain, primary},
    scene::{Command, GatherItem, Gathering, LookAt, Reading, Shelf as Skills, ShelfWork, Shelved, Skill, SkillDraft, Works},
    theme::{MONO, Theme, mix},
};

pub struct Shelf {
    pub open: bool,
    find: Entity<Input>,
    /// 펼친 줄. 같은 스킬이 프로젝트와 개인에 함께 보일 수 있어 줄마다 이름을 붙인다.
    spot: Option<SharedString>,
    reading: Option<Reading>,
    gathering: Option<Gathering>,
    /// 내용이 다른 스킬에서 남기기로 고른 자리
    keep: HashMap<SharedString, SharedString>,
    form: Option<Form>,
    /// 새 스킬이나 초안을 둘 곳. 고르지 않았으면 읽는 초안의 자리나 첫 자리.
    home: Option<SharedString>,
    choosing_home: bool,
    busy: bool,
    /// 마지막으로 한 일의 결과나 실패한 까닭
    note: Option<(bool, SharedString)>,
}

/// 직접 쓰는 새 스킬.
struct Form {
    name: Entity<Input>,
    about: Entity<Input>,
    text: Entity<Input>,
}

const MANY: usize = 8;

impl Shelf {
    pub fn new(_: &mut Window, cx: &mut Context<Desk>) -> Self {
        let find = cx.new(|cx| Input::new(word!("Find a skill"), cx).line());
        cx.observe(&find, |_, _, cx| cx.notify()).detach();
        Self { open: false, find, spot: None, reading: None, gathering: None, keep: HashMap::new(), form: None, home: None, choosing_home: false, busy: false, note: None }
    }
}

impl Desk {
    pub fn open_shelf(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.editor = None;
        self.menu = None;
        self.shelf.open = true;
        self.focus.focus(window, cx);
        cx.notify();
    }

    /// 요청을 쓰다가 왔으면 그리로 돌아간다. 쓰던 새 스킬은 남는다.
    pub fn leave_shelf(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.shelf.open {
            return;
        }
        self.shelf.open = false;
        self.shelf.gathering = None;
        self.shelf.note = None;
        self.close_reading();
        if self.composing() { self.compose_again(window, cx) } else { self.focus.focus(window, cx) }
        cx.notify();
    }

    fn close_reading(&mut self) {
        self.shelf.spot = None;
        self.shelf.reading = None;
        self.shelf.home = None;
        self.shelf.choosing_home = false;
    }

    /// 다리가 이미 보낸 글은 앞서 쓰던 말이라 접는다. 쓰던 새 스킬은 남는다.
    pub fn forget_shelf_words(&mut self) {
        self.close_reading();
        self.shelf.gathering = None;
        self.shelf.note = None;
    }

    pub fn read_draft(&mut self, key: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        self.open_shelf(window, cx);
        self.close_reading();
        self.read(spot("drafts", key), key, cx);
    }

    /// 줄을 펼치거나 접는다.
    fn read(&mut self, spot: SharedString, key: &SharedString, cx: &mut Context<Self>) {
        let open = self.shelf.spot.as_ref() != Some(&spot);
        self.close_reading();
        self.shelf.note = None;
        if open {
            self.shelf.spot = Some(spot);
            self.send(Command::Read { key: key.clone() });
        }
        cx.notify();
    }

    pub fn opened(&mut self, reading: Reading, cx: &mut Context<Self>) {
        self.shelf.reading = Some(reading);
        cx.notify();
    }

    /// 모으면 무엇이 바뀌는지 먼저 본다.
    fn look(&mut self, keys: Vec<SharedString>, cx: &mut Context<Self>) {
        self.shelf.note = None;
        let items = keys.into_iter().map(|key| LookAt { keep: self.shelf.keep.get(&key).cloned(), key }).collect();
        self.send(Command::Look { items });
        cx.notify();
    }

    pub fn looked(&mut self, gathering: Gathering, cx: &mut Context<Self>) {
        self.close_reading();
        self.shelf.gathering = Some(gathering);
        cx.notify();
    }

    fn keep(&mut self, key: &SharedString, place: SharedString, cx: &mut Context<Self>) {
        self.shelf.keep.insert(key.clone(), place);
        let keys = self.shelf.gathering.iter().flat_map(|gathering| &gathering.items).map(|item| item.key.clone()).collect();
        self.look(keys, cx);
    }

    fn shelve(&mut self, command: Command, cx: &mut Context<Self>) {
        self.shelf.busy = true;
        self.shelf.note = None;
        self.send(command);
        cx.notify();
    }

    pub fn shelved(&mut self, shelved: Shelved, cx: &mut Context<Self>) {
        self.shelf.busy = false;
        match (shelved.what, shelved.ok) {
            // 실패했으면 다시 봐야 한다. 그사이 파일이 바뀌었을 수 있다.
            (ShelfWork::Gather, _) => {
                self.shelf.gathering = None;
                self.shelf.keep.clear();
            }
            (ShelfWork::Write, true) => {
                self.shelf.form = None;
                self.shelf.home = None;
            }
            (ShelfWork::Save | ShelfWork::Discard, true) | (ShelfWork::Read, _) => self.close_reading(),
            _ => {}
        }
        self.shelf.note = (!shelved.note.is_empty()).then_some((shelved.ok, shelved.note));
        cx.notify();
    }

    fn write_skill(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.close_reading();
        self.shelf.note = None;
        if self.shelf.form.is_none() {
            let field = |hint: &'static str, page: bool, cx: &mut Context<Self>| {
                let input = cx.new(|cx| if page { Input::new(hint, cx).page() } else { Input::new(hint, cx).line() });
                cx.observe(&input, |_, _, cx| cx.notify()).detach();
                input
            };
            self.shelf.form = Some(Form {
                name: field("release-notes", false, cx),
                about: field(word!("Use when writing release notes for this app"), false, cx),
                text: field(word!("What an agent should do, and what it would otherwise get wrong"), true, cx),
            });
        }
        if let Some(form) = &self.shelf.form {
            form.name.focus_handle(cx).focus(window, cx);
        }
        cx.notify();
    }

    fn home(&self, works: &Works) -> Option<SharedString> {
        let read = self.shelf.reading.as_ref().and_then(|reading| reading.home.clone());
        self.shelf.home.clone().or(read).or_else(|| works.shelf.homes.first().map(|home| home.key.clone()))
    }

    pub fn shelf_page(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let (shelf, skills) = (&self.shelf, &works.shelf);
        let title = div()
            .flex()
            .items_center()
            .gap(px(8.))
            .child(div().flex_1().text_size(px(24.)).line_height(px(34.)).font_weight(FontWeight::SEMIBOLD).child(say!("Skills")))
            .child(button("ask-skill", theme).child(say!("Ask an agent to write one")).on_click(cx.listener(|this, _, window, cx| this.ask_for(true, window, cx))))
            .child(button("write-skill", theme).child(icon(PLUS, 15., 2.2, theme.ink)).child(say!("Write one")).on_click(cx.listener(|this, _, window, cx| this.write_skill(window, cx))))
            .child(plain("close-skills", CLOSE, theme).on_click(cx.listener(|this, _, window, cx| this.leave_shelf(window, cx))));
        let about = say!("Instructions your agents follow for a particular kind of work. Each one is kept once, in a shared .agents/skills folder, and every agent uses that one.");
        let page = div()
            .flex()
            .flex_col()
            .w_full()
            .max_w(px(760.))
            .pt(px(56.))
            .pb(px(48.))
            .gap(px(14.))
            .child(title)
            .child(small(theme).text_size(px(13.)).child(about))
            .children(shelf.note.clone().map(|(ok, note)| {
                small(theme).px(px(12.)).py(px(8.)).rounded(px(8.)).text_color(theme.ink).bg(if ok { theme.sunken } else { mix(theme.fail, 0.1, theme.panel) }).child(note)
            }))
            .children(shelf.form.as_ref().map(|form| self.form(form, works, theme, cx)))
            .when(!skills.drafts.is_empty(), |this| {
                this.child(heading(say!("Read these before agents use them"), Some(skills.drafts.len()), theme).mt(px(12.)))
                    .child(list(theme).children(skills.drafts.iter().enumerate().map(|(index, draft)| self.draft_row(draft, index, works, theme, cx))))
            });
        let page = match &shelf.gathering {
            Some(gathering) => page.child(self.gathering(gathering, theme, cx)),
            None => self.shelves(page, skills, theme, cx),
        };
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_w_0()
            .h_full()
            .child(div().id("shelf").flex_1().min_h_0().overflow_y_scroll().flex().flex_col().items_center().px(px(32.)).child(page))
            .children(shelf.gathering.as_ref().map(|gathering| self.decide(gathering, theme, cx)))
    }

    fn shelves(&self, page: Div, skills: &Skills, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let find = self.shelf.find.read(cx).text().trim().to_lowercase();
        let fits = |skill: &&Skill| find.is_empty() || skill.name.to_lowercase().contains(&find) || skill.about.to_lowercase().contains(&find);
        let total = skills.skills().count();
        let loose: Vec<_> = skills.loose.iter().filter(fits).collect();
        // 내용이 다른 것은 하나씩 고르게 하고, 나머지는 한 번에 모을 수 있다.
        let easy: Vec<_> = loose.iter().filter(|skill| !skill.choose).map(|skill| skill.key.clone()).collect();
        let groups: Vec<_> = skills.groups.iter().enumerate().filter_map(|(at, group)| {
            let rows: Vec<_> = group.rows.iter().filter(fits).collect();
            let hint = group.hint.clone().filter(|_| rows.is_empty() && find.is_empty());
            (!rows.is_empty() || hint.is_some()).then(|| {
                div()
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .mt(px(12.))
                    .child(div().flex().items_center().gap(px(10.)).child(heading(group.title.clone(), Some(rows.len()), theme).flex_none()).child(small(theme).text_color(theme.faint).min_w_0().truncate().child(group.place.clone())))
                    .children(hint.map(|hint| small(theme).child(hint)))
                    .when(!rows.is_empty(), |this| this.child(list(theme).children(rows.into_iter().enumerate().map(|(index, skill)| self.skill_row(skill, spot(&format!("group/{at}"), &skill.key), index, false, skills, theme, cx)))))
            })
        }).collect();
        page.when(total > MANY, |this| this.child(floating(theme).rounded(px(10.)).px(px(12.)).py(px(7.)).text_size(px(13.)).child(self.shelf.find.clone())))
            .when(!loose.is_empty(), |this| {
                this.child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .mt(px(12.))
                        .child(heading(say!("Not shared by every agent"), Some(loose.len()), theme).flex_1())
                        .when(easy.len() > 1, |this| {
                            this.child(button("gather-all", theme).h(px(28.)).child(say!("Gather {n}…", n = easy.len())).on_click(cx.listener(move |this, _, _, cx| this.look(easy.clone(), cx))))
                        }),
                )
                .child(list(theme).children(loose.iter().enumerate().map(|(index, skill)| self.skill_row(skill, spot("loose", &skill.key), index, true, skills, theme, cx))))
            })
            .children(groups)
            .when(total == 0, |this| this.child(small(theme).mt(px(12.)).child(say!("There are no skills on this computer yet."))))
    }

    fn skill_row(&self, skill: &Skill, spot: SharedString, index: usize, loose: bool, skills: &Skills, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let open = self.shelf.spot.as_ref() == Some(&spot);
        let gather = loose.then(|| {
            let key = skill.key.clone();
            button(SharedString::from(format!("gather/{key}")), theme)
                .h(px(28.))
                .child(if skill.choose { say!("Choose…") } else { say!("Gather…") })
                .on_click(cx.listener(move |this, _, _, cx| this.look(vec![key.clone()], cx)))
        });
        let reading = open.then(|| {
            let projects = div().flex().flex_wrap().gap(px(14.)).children(skills.projects.iter().filter(|_| !skill.own).map(|project| {
                let on = skill.projects.contains(&project.id);
                let (id, name) = (project.id.clone(), skill.name.clone());
                small(theme)
                    .id(SharedString::from(format!("pick/{id}")))
                    .flex()
                    .items_center()
                    .gap(px(7.))
                    .text_color(theme.ink)
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, _| this.send(Command::Pick { project: id.clone(), name: name.clone(), on: !on })))
                    .child(check(on, theme))
                    .child(say!("Use for work in {project}", project = project.name))
            }));
            self.reading(&skill.key, theme, cx).when(!skill.own && !skills.projects.is_empty(), |this| this.child(projects))
        });
        self.line(&skill.name, &skill.about, &skill.note, &skill.key, spot, index, theme, cx, gather, reading)
    }

    fn draft_row(&self, draft: &SkillDraft, index: usize, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let spot = spot("drafts", &draft.key);
        let reading = (self.shelf.spot.as_ref() == Some(&spot)).then(|| {
            let ready = draft.ready && !self.shelf.busy && self.shelf.reading.is_some();
            let (save, discard) = (draft.key.clone(), draft.key.clone());
            self.reading(&draft.key, theme, cx).child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(px(8.))
                    .child(small(theme).child(say!("Save it for")))
                    .child(self.home_picker(works, theme, cx))
                    .child(div().flex_1())
                    .child(button("discard", theme).child(say!("Discard")).on_click(cx.listener(move |this, _, _, cx| this.shelve(Command::Discard { key: discard.clone() }, cx))))
                    .child(primary("save", ready, theme).child(say!("Save")).when(ready, |this| {
                        this.on_click(cx.listener(move |this, _, _, cx| {
                            if let Some(home) = this.home(&this.works) {
                                this.shelve(Command::Save { key: save.clone(), home }, cx);
                            }
                        }))
                    })),
            )
        });
        self.line(&draft.name, &draft.about, &draft.note, &draft.key, spot, index, theme, cx, None, reading)
    }

    /// 목록의 한 줄. 누르면 글이 펼쳐진다.
    #[allow(clippy::too_many_arguments)]
    fn line(
        &self, name: &SharedString, about: &SharedString, note: &SharedString, key: &SharedString, spot: SharedString, index: usize, theme: &Theme, cx: &mut Context<Self>,
        action: Option<Stateful<Div>>, reading: Option<Div>,
    ) -> Div {
        let open = reading.is_some();
        let key = key.clone();
        let head = div()
            .id(spot.clone())
            .flex()
            .flex_col()
            .flex_1()
            .min_w_0()
            .gap(px(1.))
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| this.read(spot.clone(), &key, cx)))
            .child(div().font_weight(FontWeight::SEMIBOLD).text_size(px(13.5)).child(name.clone()))
            .child(small(theme).when(!open, |this| this.line_clamp(2).text_ellipsis()).child(about.clone()))
            .when(!note.is_empty(), |this| this.child(small(theme).text_color(theme.faint).child(note.clone())));
        div()
            .flex()
            .flex_col()
            .gap(px(10.))
            .px(px(16.))
            .py(px(11.))
            .when(index > 0, |this| this.border_t_1().border_color(theme.line))
            .child(div().flex().items_center().gap(px(12.)).child(head).children(action))
            .children(reading)
    }

    fn reading(&self, key: &SharedString, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let column = div().flex().flex_col().gap(px(10.));
        let Some(reading) = self.shelf.reading.as_ref().filter(|reading| reading.key == *key) else { return column.child(small(theme).child(say!("Opening…"))) };
        let path = reading.path.clone();
        column
            .child(
                div().flex().items_center().gap(px(10.)).child(small(theme).flex_1().min_w_0().truncate().child(reading.facts.clone())).child(
                    small(theme)
                        .id("open-folder")
                        .flex_none()
                        .underline()
                        .cursor_pointer()
                        .on_click(cx.listener(move |_, _, _, cx| cx.open_with_system(Path::new(path.as_ref()))))
                        .child(say!("Open its folder")),
                ),
            )
            .children(reading.notes.iter().map(|note| warning(note.clone(), theme)))
            .child(text_box("skill-text", &reading.text, theme))
    }

    fn home_picker(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let chosen = self.home(works);
        let label = works.shelf.homes.iter().find(|home| Some(&home.key) == chosen.as_ref()).map_or(say!("Choose").into(), |home| home.label.clone());
        let homes = || {
            dropdown("homes", theme)
                .w(px(380.))
                .max_h(px(260.))
                .overflow_y_scroll()
                .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                    this.shelf.choosing_home = false;
                    cx.notify();
                }))
                .children(works.shelf.homes.iter().map(|home| {
                    let key = home.key.clone();
                    menu_item(home.key.clone(), theme)
                        .child(div().flex_none().when(Some(&home.key) == chosen.as_ref(), |this| this.font_weight(FontWeight::SEMIBOLD)).child(home.label.clone()))
                        .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(theme.muted).child(home.about.clone()))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.shelf.home = Some(key.clone());
                            this.shelf.choosing_home = false;
                            cx.notify();
                        }))
                }))
        };
        div()
            .relative()
            .child(button("home", theme).child(label).child(icon(CHEVRON, 14., 2., theme.muted)).on_click(cx.listener(|this, _, _, cx| {
                this.shelf.choosing_home = !this.shelf.choosing_home;
                cx.notify();
            })))
            .when(self.shelf.choosing_home, |this| this.child(deferred(homes())))
    }

    fn form(&self, form: &Form, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let filled = |input: &Entity<Input>| !input.read(cx).text().trim().is_empty();
        let ready = !self.shelf.busy && filled(&form.name) && filled(&form.about) && filled(&form.text);
        let field = |label: &'static str, input: &Entity<Input>| {
            div().flex().items_start().gap(px(12.)).px(px(16.)).py(px(9.)).border_b_1().border_color(theme.line).child(small(theme).flex_none().w(px(76.)).pt(px(1.)).child(label)).child(div().flex_1().min_w_0().child(input.clone()))
        };
        floating(theme)
            .rounded(px(12.))
            .flex()
            .flex_col()
            .child(field(say!("Name"), &form.name))
            .child(field(say!("When to use"), &form.about))
            .child(div().px(px(16.)).py(px(10.)).child(form.text.clone()))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .p(px(12.))
                    .child(small(theme).pl(px(4.)).child(say!("Save it for")))
                    .child(self.home_picker(works, theme, cx))
                    .child(div().flex_1())
                    .child(button("drop-form", theme).child(say!("Cancel")).on_click(cx.listener(|this, _, _, cx| {
                        this.shelf.form = None;
                        this.close_reading();
                        cx.notify();
                    })))
                    .child(primary("write", ready, theme).child(say!("Save")).when(ready, |this| this.on_click(cx.listener(|this, _, _, cx| this.save_form(cx))))),
            )
    }

    fn save_form(&mut self, cx: &mut Context<Self>) {
        let (Some(form), Some(home)) = (&self.shelf.form, self.home(&self.works)) else { return };
        let text = |input: &Entity<Input>| input.read(cx).text().to_string();
        let command = Command::Write { home, name: text(&form.name), about: text(&form.about), text: text(&form.text) };
        self.shelve(command, cx);
    }

    /// 모으면 무엇이 어디로 가는지.
    fn gathering(&self, gathering: &Gathering, theme: &Theme, cx: &mut Context<Self>) -> Div {
        div()
            .flex()
            .flex_col()
            .gap(px(10.))
            .mt(px(12.))
            .child(heading(say!("What will change"), None, theme))
            .when(!gathering.items.is_empty(), |this| this.child(list(theme).children(gathering.items.iter().enumerate().map(|(index, item)| self.gather_item(item, index, theme, cx)))))
            .children(gathering.left.iter().map(|line| warning(line.clone(), theme)))
    }

    fn gather_item(&self, item: &GatherItem, index: usize, theme: &Theme, cx: &mut Context<Self>) -> Div {
        div()
            .flex()
            .flex_col()
            .gap(px(4.))
            .px(px(16.))
            .py(px(11.))
            .when(index > 0, |this| this.border_t_1().border_color(theme.line))
            .child(div().font_weight(FontWeight::SEMIBOLD).text_size(px(13.5)).child(item.name.clone()))
            .when(!item.versions.is_empty(), |this| this.child(small(theme).child(say!("These are different. Choose the one to keep. The other goes to a backup folder."))))
            .when(!item.versions.is_empty(), |this| {
                this.child(div().flex().gap(px(10.)).my(px(6.)).children(item.versions.iter().map(|version| {
                    let (key, place) = (item.key.clone(), version.place.clone());
                    div()
                        .id(SharedString::from(format!("keep/{}/{place}", item.key)))
                        .flex()
                        .flex_col()
                        .flex_1()
                        .min_w_0()
                        .gap(px(6.))
                        .p(px(10.))
                        .rounded(px(10.))
                        .border_1()
                        .border_color(if version.keep { theme.ink } else { theme.line_strong })
                        .cursor_pointer()
                        .on_click(cx.listener(move |this, _, _, cx| this.keep(&key, place.clone(), cx)))
                        .child(div().flex().items_center().gap(px(8.)).child(check(version.keep, theme)).child(div().min_w_0().truncate().text_size(px(13.)).font_weight(FontWeight::MEDIUM).child(version.label.clone())))
                        .child(small(theme).child(version.facts.clone()))
                        .child(text_box(format!("version/{}/{}", item.key, version.place), &version.text, theme))
                })))
            })
            .children(item.steps.iter().map(|step| small(theme).child(step.clone())))
            .children(item.notes.iter().map(|note| warning(note.clone(), theme)))
    }

    /// 모을지 정하는 줄. 목록이 길어도 늘 아래에 보인다.
    fn decide(&self, gathering: &Gathering, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let ready = gathering.ready > 0 && !self.shelf.busy;
        let label = match gathering.ready {
            0 => say!("Gather").to_string(),
            1 => say!("Gather {n} skill", n = 1),
            n => say!("Gather {n} skills", n = n),
        };
        div().flex().flex_none().justify_center().px(px(32.)).py(px(12.)).border_t_1().border_color(theme.line).bg(theme.panel).child(
            div()
                .flex()
                .items_center()
                .w_full()
                .max_w(px(760.))
                .gap(px(10.))
                .child(small(theme).flex_1().min_w_0().mr(px(10.)).child(say!("Nothing has moved yet. Nothing is deleted: copies that are replaced go to a backup folder.")))
                .child(button("cancel", theme).child(say!("Cancel")).on_click(cx.listener(|this, _, _, cx| {
                    this.shelf.gathering = None;
                    this.shelf.keep.clear();
                    cx.notify();
                })))
                .child(primary("gather", ready, theme).child(SharedString::from(label)).when(ready, |this| this.on_click(cx.listener(|this, _, _, cx| this.shelve(Command::Gather, cx))))),
        )
    }
}

fn spot(list: &str, key: &SharedString) -> SharedString {
    format!("{list}/{key}").into()
}

fn small(theme: &Theme) -> Div {
    div().text_size(px(12.5)).line_height(px(18.)).text_color(theme.muted)
}

fn list(theme: &Theme) -> Div {
    div().flex().flex_col().rounded(px(12.)).border_1().border_color(theme.line).bg(theme.panel)
}

fn warning(text: SharedString, theme: &Theme) -> Div {
    small(theme).px(px(8.)).py(px(4.)).rounded(px(6.)).bg(mix(theme.fail, 0.08, theme.panel)).text_color(theme.ink).child(text)
}

/// 에이전트가 읽는 글 그대로.
fn text_box(id: impl Into<SharedString>, text: &SharedString, theme: &Theme) -> Stateful<Div> {
    div().id(id.into()).p(px(12.)).max_h(px(320.)).overflow_y_scroll().rounded(px(8.)).bg(theme.sunken).font_family(MONO).text_size(px(11.5)).line_height(px(17.)).child(text.clone())
}
