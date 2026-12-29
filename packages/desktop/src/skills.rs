//! 스킬 화면: 가져온 스킬의 목록과, 새로 가져오기. 가져오기 전에 무엇이 들어 있는지 먼저 보인다.

use std::collections::HashSet;

use gpui::{Context, Div, Entity, Focusable, FontWeight, PathPromptOptions, SharedString, Stateful, Window, div, prelude::*, px};

use crate::{
    app::Desk,
    input::{Input, Submitted},
    parts::{CLOSE, FOLDER, SHIELD, button, check, floating, heading, icon, plain, primary},
    scene::{Added, Command, Found, SkillItem, Kept, Looked, Works},
    theme::{MONO, Theme, mix},
};

pub struct Shelf {
    pub open: bool,
    input: Entity<Input>,
    /// 보는 중이거나 가져오는 중
    busy: Option<Busy>,
    found: Option<Found>,
    picked: HashSet<SharedString>,
    /// 글을 펼쳐 본 스킬
    reading: Option<SharedString>,
    /// 지울지 한 번 더 묻는 스킬
    removing: Option<SharedString>,
    error: Option<SharedString>,
}

#[derive(Clone, Copy, PartialEq)]
enum Busy {
    Looking,
    Adding,
}

impl Shelf {
    pub fn new(window: &mut Window, cx: &mut Context<Desk>) -> Self {
        let input = cx.new(|cx| Input::new("owner/repo, a GitHub address, or a folder", cx).line());
        cx.observe(&input, |_, _, cx| cx.notify()).detach();
        cx.subscribe_in(&input, window, |this, _, _: &Submitted, _, cx| this.look(cx)).detach();
        Self { open: false, input, busy: None, found: None, picked: HashSet::new(), reading: None, removing: None, error: None }
    }
}

impl Desk {
    pub fn open_shelf(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.shelf.open = true;
        self.shelf.input.focus_handle(cx).focus(window, cx);
        cx.notify();
    }

    /// 요청을 쓰다가 왔으면 그리로 돌아간다.
    pub fn leave_shelf(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.shelf.open {
            return;
        }
        self.shelf.open = false;
        self.shelf.removing = None;
        self.drop_found(cx);
        if self.composing() { self.compose(window, cx) } else { self.focus.focus(window, cx) }
    }

    fn look(&mut self, cx: &mut Context<Self>) {
        let source = self.shelf.input.read(cx).text().trim().to_string();
        if source.is_empty() || self.shelf.busy == Some(Busy::Adding) {
            return;
        }
        self.shelf.found = None;
        self.shelf.error = None;
        self.shelf.busy = Some(Busy::Looking);
        self.send(Command::Look { source: Some(source) });
        cx.notify();
    }

    fn look_at(&mut self, source: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.shelf.input.update(cx, |input, cx| {
            input.set_text(source, window, cx);
            input.focus_handle(cx).focus(window, cx);
        });
        self.look(cx);
    }

    fn look_in_folder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let chosen = cx.prompt_for_paths(PathPromptOptions { files: false, directories: true, multiple: false, prompt: Some("Look".into()) });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = chosen.await else { return };
            let Some(path) = paths.into_iter().next() else { return };
            this.update_in(cx, |this, window, cx| this.look_at(&path.to_string_lossy(), window, cx)).ok();
        })
        .detach();
    }

    /// 보던 것을 버린다. 아무것도 가져오지 않는다.
    fn drop_found(&mut self, cx: &mut Context<Self>) {
        if self.shelf.busy != Some(Busy::Adding) {
            self.shelf.busy = None;
            self.shelf.found = None;
            self.shelf.error = None;
            self.send(Command::Look { source: None });
        }
        cx.notify();
    }

    pub fn looked(&mut self, looked: Looked, cx: &mut Context<Self>) {
        self.shelf.busy = None;
        self.shelf.reading = None;
        match looked {
            Looked::Found(found) => {
                // 하나뿐이면 바로 읽게 펼친다. 여럿이면 사용자가 읽고 고른다.
                self.shelf.picked.clear();
                if let [only] = &found.items[..] {
                    self.shelf.reading = Some(only.name.clone());
                    if !only.same {
                        self.shelf.picked.insert(only.name.clone());
                    }
                }
                self.shelf.found = Some(found);
            }
            Looked::Failed { error } => self.shelf.error = Some(error),
        }
        cx.notify();
    }

    fn add_picked(&mut self, cx: &mut Context<Self>) {
        self.shelf.busy = Some(Busy::Adding);
        self.shelf.error = None;
        self.send(Command::Add { skills: self.shelf.picked.iter().cloned().collect() });
        cx.notify();
    }

    pub fn added(&mut self, added: Added, window: &mut Window, cx: &mut Context<Self>) {
        self.shelf.busy = None;
        self.shelf.error = added.error;
        if self.shelf.error.is_none() {
            self.shelf.found = None;
            self.shelf.input.update(cx, |input, cx| input.set_text("", window, cx));
            if self.composing() {
                self.choose_skills(added.skills);
                self.leave_shelf(window, cx);
            }
        }
        cx.notify();
    }

    pub fn shelf_page(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let shelf = &self.shelf;
        let looking = shelf.busy == Some(Busy::Looking);
        let ready = shelf.busy.is_none() && !shelf.input.read(cx).text().trim().is_empty();
        let small = || div().text_size(px(13.)).line_height(px(19.5)).text_color(theme.muted);
        let source = floating(theme)
            .rounded(px(12.))
            .flex()
            .items_center()
            .gap(px(8.))
            .pl(px(16.))
            .pr(px(8.))
            .py(px(8.))
            .child(div().flex_1().min_w_0().child(shelf.input.clone()))
            .child(plain("look-folder", FOLDER, theme).on_click(cx.listener(|this, _, window, cx| this.look_in_folder(window, cx))))
            .child(if looking {
                button("look", theme).child("Stop looking").on_click(cx.listener(|this, _, _, cx| this.drop_found(cx)))
            } else {
                primary("look", ready, theme).child("Look inside").when(ready, |this| this.on_click(cx.listener(|this, _, _, cx| this.look(cx))))
            });
        let nearby = div().flex().flex_wrap().items_center().gap(px(6.)).child(small().child("On this computer:")).children(works.nearby.iter().map(|place| {
            let source = place.source.clone();
            button(place.source.clone(), theme).h(px(26.)).px(px(9.)).text_size(px(12.)).child(place.label.clone()).on_click(cx.listener(move |this, _, window, cx| this.look_at(&source, window, cx)))
        }));
        let page = div()
            .flex()
            .flex_col()
            .w_full()
            .max_w(px(720.))
            .pt(px(56.))
            .pb(px(48.))
            .gap(px(14.))
            .child(
                div().flex().items_center().child(div().flex_1().text_size(px(24.)).line_height(px(34.)).font_weight(FontWeight::SEMIBOLD).child("Skills")).child(
                    plain("close-skills", CLOSE, theme).on_click(cx.listener(|this, _, window, cx| this.leave_shelf(window, cx))),
                ),
            )
            .child(small().child("Instructions your agents can follow for a particular kind of work. Bring them in from a repository, a plugin or a folder, then choose them when you ask for work."))
            .child(source)
            .when(!works.nearby.is_empty() && shelf.found.is_none() && !looking, |this| this.child(nearby))
            .when(looking, |this| this.child(small().child("Looking inside. Nothing is added yet.")))
            .children(shelf.error.clone().map(|error| small().text_color(theme.fail).child(error)));
        let page = match &shelf.found {
            Some(found) => page.child(self.found(found, theme, cx)),
            None if works.shelf.is_empty() => page,
            None => page.child(heading("Added", Some(works.shelf.len()), theme).mt(px(14.))).child(
                div().flex().flex_col().rounded(px(12.)).border_1().border_color(theme.line).bg(theme.panel).children(works.shelf.iter().enumerate().map(|(index, skill)| self.kept(skill, index, theme, cx))),
            ),
        };
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_w_0()
            .h_full()
            .child(div().id("shelf").flex_1().min_h_0().overflow_y_scroll().flex().flex_col().items_center().px(px(32.)).child(page))
            .when(shelf.found.is_some(), |this| this.child(self.decide(theme, cx)))
    }

    fn kept(&self, skill: &Kept, index: usize, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let name = skill.name.clone();
        let asking = self.shelf.removing.as_ref() == Some(&name);
        lined(index, theme)
            .flex()
            .items_center()
            .gap(px(12.))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .child(div().font_weight(FontWeight::SEMIBOLD).text_size(px(13.5)).child(skill.name.clone()))
                    .child(div().text_size(px(12.5)).line_height(px(18.)).text_color(theme.muted).line_clamp(2).text_ellipsis().child(skill.about.clone()))
                    .child(div().text_size(px(12.)).text_color(theme.faint).truncate().child(skill.from.clone())),
            )
            .child(
                button(SharedString::from(format!("remove/{name}")), theme)
                    .h(px(28.))
                    .when(asking, |this| this.border_color(theme.fail).text_color(theme.fail))
                    .child(if asking { "Remove it?" } else { "Remove" })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if this.shelf.removing.take().as_ref() == Some(&name) {
                            this.send(Command::Remove { skill: name.clone() });
                        } else {
                            this.shelf.removing = Some(name.clone());
                        }
                        cx.notify();
                    })),
            )
    }

    fn found(&self, found: &Found, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let new = found.items.iter().filter(|item| !item.same).count();
        let all = self.shelf.picked.len() == new;
        let small = || div().text_size(px(12.5)).line_height(px(18.)).text_color(theme.muted);
        div()
            .flex()
            .flex_col()
            .gap(px(12.))
            .mt(px(6.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(heading("Found", Some(found.items.len()), theme).flex_none())
                    .child(small().flex_1().min_w_0().truncate().child(found.from.clone()))
                    .when(new > 1, |this| {
                        this.child(button("all", theme).h(px(26.)).child(if all { "Choose none" } else { "Choose all" }).on_click(cx.listener(move |this, _, _, cx| {
                            this.shelf.picked = match &this.shelf.found {
                                Some(found) if !all => found.items.iter().filter(|item| !item.same).map(|item| item.name.clone()).collect(),
                                _ => HashSet::new(),
                            };
                            cx.notify();
                        })))
                    }),
            )
            .child(
                div().flex().flex_col().rounded(px(12.)).border_1().border_color(theme.line).bg(theme.panel).children(found.items.iter().enumerate().map(|(index, item)| self.item(item, index, theme, cx))),
            )
            .children(found.left.iter().map(|line| small().child(line.clone())))
    }

    /// 가져올지 정하는 줄. 목록이 길어도 늘 아래에 보인다.
    fn decide(&self, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let adding = self.shelf.busy == Some(Busy::Adding);
        let count = self.shelf.picked.len();
        let ready = count > 0 && !adding;
        let warning = "Someone else may have written these. Your agents will follow them and can run their scripts, so add only what you trust. You get exactly what is shown here.";
        div().flex().flex_none().justify_center().px(px(32.)).py(px(12.)).border_t_1().border_color(theme.line).bg(theme.panel).child(
            div()
                .flex()
                .items_center()
                .w_full()
                .max_w(px(720.))
                .gap(px(10.))
                .child(icon(SHIELD, 16., 2., theme.muted))
                .child(div().flex_1().min_w_0().mr(px(10.)).text_size(px(12.5)).line_height(px(18.)).text_color(theme.muted).child(warning))
                .child(button("cancel", theme).child("Cancel").on_click(cx.listener(|this, _, _, cx| this.drop_found(cx))))
                .child(
                    primary("add", ready, theme)
                        .child(SharedString::from(match (adding, count) {
                            (true, _) => "Adding…".into(),
                            (_, 0) => "Add".into(),
                            (_, 1) => "Add 1 skill".into(),
                            (_, n) => format!("Add {n} skills"),
                        }))
                        .when(ready, |this| this.on_click(cx.listener(|this, _, _, cx| this.add_picked(cx)))),
                ),
        )
    }

    fn item(&self, item: &SkillItem, index: usize, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let reading = self.shelf.reading.as_ref() == Some(&item.name);
        let small = || div().text_size(px(12.5)).line_height(px(18.)).text_color(theme.muted);
        let link = |id: &str| -> Stateful<Div> { div().id(SharedString::from(format!("{id}/{}", item.name))).flex_none().text_size(px(12.5)).underline().text_color(theme.muted).cursor_pointer() };
        let (pick, read) = (item.name.clone(), item.name.clone());
        lined(index, theme)
            .flex()
            .items_start()
            .gap(px(12.))
            .child(
                div().id(SharedString::from(format!("pick/{}", item.name))).flex_none().p(px(4.)).m(px(-4.)).mt(px(-1.)).map(|this| {
                    if item.same {
                        this.opacity(0.4).child(check(true, theme))
                    } else {
                        this.cursor_pointer().child(check(self.shelf.picked.contains(&item.name), theme)).on_click(cx.listener(move |this, _, _, cx| {
                            if !this.shelf.picked.remove(&pick) {
                                this.shelf.picked.insert(pick.clone());
                            }
                            cx.notify();
                        }))
                    }
                }),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .gap(px(3.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(12.))
                            .child(div().flex_1().min_w_0().truncate().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).child(item.name.clone()))
                            .when(item.same, |this| this.child(small().flex_none().child("Already added")))
                            .child(link("read").child(if reading { "Close" } else { "Read it" }).on_click(cx.listener(move |this, _, _, cx| {
                                this.shelf.reading = (this.shelf.reading.as_ref() != Some(&read)).then(|| read.clone());
                                cx.notify();
                            })))
                            .children(item.link.clone().map(|url| link("web").child("All files").on_click(move |_, _, cx| cx.open_url(&url)))),
                    )
                    .child(small().when(!reading, |this| this.line_clamp(2).text_ellipsis()).child(item.about.clone()))
                    .child(small().text_color(theme.faint).child(item.facts.clone()))
                    .children(item.notes.iter().map(|note| small().px(px(8.)).py(px(4.)).mt(px(3.)).rounded(px(6.)).bg(mix(theme.fail, 0.08, theme.panel)).text_color(theme.ink).child(note.clone())))
                    .when(reading, |this| {
                        this.child(
                            div()
                                .id(SharedString::from(format!("text/{}", item.name)))
                                .mt(px(6.))
                                .p(px(12.))
                                .max_h(px(320.))
                                .overflow_y_scroll()
                                .rounded(px(8.))
                                .bg(theme.sunken)
                                .font_family(MONO)
                                .text_size(px(11.5))
                                .line_height(px(17.))
                                .child(item.text.clone()),
                        )
                    }),
            )
    }
}

/// 목록의 한 줄. 첫 줄이 아니면 위에 선을 긋는다.
fn lined(index: usize, theme: &Theme) -> Div {
    div().px(px(16.)).py(px(12.)).when(index > 0, |this| this.border_t_1().border_color(theme.line))
}
