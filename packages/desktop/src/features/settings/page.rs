//! 설정 화면: 어느 프로젝트에서나 쓰는 것. 전역 스킬, 연결된 서비스, 새 작업의 기본값, 이 앱의 언어. 스킬 하나를 읽고 고치는 판은 skills 기능에, 서비스의 판은 services 기능에 있다.
//! 값과 어느 값이 이기는지는 @mshr/settings가 맡는다. 새 작업의 설정은 ITEMS에 한 줄을 더하면 여기와 프로젝트 설정(projects 기능)에 함께 보인다.

use gpui::{AnyElement, Context, Div, Focusable, FontWeight, SharedString, Stateful, Window, div, prelude::*, px};

use crate::{
    app::Desk,
    features::{
        settings::{State, wire::{Settings, Way}},
        skills::{Then, wire::{Loose, Skill}},
    },
    lib::{
        input::Input,
        parts::{BOOK, CHECK, CHECKED, CLOSE, GLOBE, PLUG, SEARCH, TOP, Hint, check, chip, icon, list, logo, pane_head, plain, primary, scrolled, segment, segments, small},
        theme::Theme,
        wire::Tone,
        words::{self, Language},
    },
    screen::Screen,
    titlebar,
    wire::Works,
};

const LIST: f32 = 250.;
const CARD: f32 = 680.;

/// 새 작업의 설정 하나. name은 @mshr/settings의 이름이다.
pub struct Item {
    pub name: &'static str,
    pub text: &'static str,
    /// 이름만으로 알기 어려운 것
    pub note: Option<&'static str>,
    pub ways: &'static [Named],
    pub now: fn(&Settings) -> Way,
}

/// 고를 수 있는 값과 그 이름. usual: 프로젝트에서, 기본값이 이것일 때 기본값을 부르는 이름.
pub struct Named {
    pub way: Way,
    pub name: &'static str,
    pub usual: &'static str,
}

const SWITCH: &[Named] = &[Named { way: Way::On, name: word!("On"), usual: word!("Default (on)") }, Named { way: Way::Off, name: word!("Off"), usual: word!("Default (off)") }];

pub const ITEMS: [Item; 3] = [
    Item {
        name: "apart",
        text: word!("Work in a worktree instead of my folder"),
        note: Some(word!("When the agent decides, it works in your folder for questions and small changes, and makes a worktree for large ones.")),
        ways: &[
            Named { way: Way::Auto, name: word!("Agent decides"), usual: word!("Default (agent decides)") },
            Named { way: Way::On, name: word!("Always"), usual: word!("Default (always)") },
            Named { way: Way::Off, name: word!("Never"), usual: word!("Default (never)") },
        ],
        now: |settings| settings.apart,
    },
    Item {
        name: "confirm",
        text: word!("Let me check what was done in a worktree before it goes into my folder"),
        note: Some(word!("When this is off, work that ends well is applied right away. If you changed the same files, nothing is applied and you are told.")),
        ways: SWITCH,
        now: |settings| settings.confirm.into(),
    },
    Item { name: "review", text: word!("Show me the plan before starting"), note: None, ways: SWITCH, now: |settings| settings.review.into() },
];

#[derive(Clone, Copy, Default, PartialEq)]
pub(super) enum Section {
    #[default]
    Skills,
    Services,
    Work,
    Language,
}

impl Desk {
    pub fn in_settings(&self) -> bool {
        self.screens.now() == Screen::Settings
    }

    pub fn open_settings(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.board.close_menu();
        self.close_editor();
        self.screens.show(Screen::Settings);
        self.settings = State::default();
        self.bench_mut().close();
        self.unpick(cx);
        self.focus.focus(window, cx);
        cx.notify();
    }

    /// 요청을 쓰다가 왔으면 그리로 돌아간다. 쓰던 스킬은 남는다.
    pub fn leave_settings(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.in_settings() {
            return;
        }
        self.bench_mut().close();
        self.screens.leave(Screen::Settings);
        self.settings = State::default();
        if self.composing() { self.compose_again(window, cx) } else { self.focus.focus(window, cx) }
        cx.notify();
    }

    /// Esc: 펼친 것부터 하나씩 접고, 더 접을 것이 없으면 나간다.
    pub fn dismiss_settings(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.settings.section == Section::Skills && self.dismiss_bench(window, cx) {
            return;
        }
        if self.settings.find.take().is_none() {
            return self.leave_settings(window, cx);
        }
        self.focus.focus(window, cx);
        cx.notify();
    }

    pub fn settings_page(&self, works: &Works, width: f32, theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
        let count = works.shelf.global().count().to_string();
        let language = words::chosen().map_or(say!("Same as This Computer"), Language::name);
        let waiting = works.shelf.waiting();
        let aside: AnyElement = match waiting {
            0 => div().text_color(theme.faint).child(count).into_any_element(),
            n => div().text_color(theme.tone_text(Tone::User)).child(say!("{n} to read", n = n)).into_any_element(),
        };
        let sections = div()
            .flex()
            .flex_col()
            .flex_none()
            .w(px(LIST))
            .h_full()
            .gap(px(1.))
            .pt(px(4.))
            .pl(px(14.))
            .pr(px(12.))
            .child(self.section(Section::Skills, BOOK, say!("Global skills"), aside, theme, cx))
            .child(self.section(Section::Services, PLUG, say!("Connected services"), div().text_color(theme.faint).children(self.services.count().map(|count| count.to_string())).into_any_element(), theme, cx))
            .child(self.section(Section::Work, CHECKED, say!("New work defaults"), div().into_any_element(), theme, cx))
            .child(self.section(Section::Language, GLOBE, say!("Language"), div().text_color(theme.faint).child(language).into_any_element(), theme, cx));
        let pane = match self.settings.section {
            Section::Language => self.languages(theme, cx),
            Section::Services => self.services_pane(theme, cx),
            Section::Work => self.work_defaults(works, theme, cx),
            Section::Skills => self.skill_pane(works, width - LIST - 14., theme, cx).unwrap_or_else(|| self.global_skills(works, theme, cx)),
        };
        div()
            .relative()
            .flex()
            .flex_col()
            .flex_1()
            .min_w_0()
            .h_full()
            .child(titlebar::grip(div().flex().flex_none().items_center().h(px(TOP)).pl(px(24.)).text_size(px(14.5)).font_weight(FontWeight::SEMIBOLD).child(say!("Settings")), cx))
            .child(div().flex().flex_1().min_h_0().child(sections).child(
                div().flex().flex_col().flex_1().min_w_0().mr(px(12.)).mb(px(12.)).rounded(px(14.)).border_1().border_color(theme.line).bg(theme.panel).overflow_hidden().children(pane),
            ))
            .into_any_element()
    }

    fn section(&self, section: Section, sign: &str, name: &'static str, aside: AnyElement, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let (here, hover) = (self.settings.section == section, theme.tint(0.04, theme.bg));
        div()
            .id(name)
            .flex()
            .flex_none()
            .items_center()
            .gap(px(9.))
            .h(px(32.))
            .px(px(10.))
            .rounded(px(8.))
            .text_size(px(13.))
            .cursor_pointer()
            .map(|this| if here { this.bg(theme.tint(0.065, theme.bg)).font_weight(FontWeight::SEMIBOLD) } else { this.hover(move |style| style.bg(hover)) })
            .child(icon(sign, 16., 1.8, if here { theme.ink } else { theme.muted }))
            .child(div().flex_none().child(name))
            .child(div().flex().flex_1().min_w_0().justify_end().text_size(px(12.)).font_weight(FontWeight::NORMAL).child(div().min_w_0().truncate().child(aside)))
            .on_click(cx.listener(move |this, _, window, cx| {
                // 이미 보고 있는 것을 다시 누르면 목록으로 돌아간다.
                if this.settings.section == section && section == Section::Skills && this.set_down(cx) {
                    this.bench_mut().close();
                }
                if section == Section::Services {
                    this.look_services();
                }
                this.settings.section = section;
                this.focus.focus(window, cx);
                cx.notify();
            }))
    }

    fn find_skill(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let input = cx.new(|cx| Input::new(word!("Find a skill"), cx).line());
        input.focus_handle(cx).focus(window, cx);
        let watch = cx.observe(&input, |_, _, cx| cx.notify());
        self.settings.find = Some((input, watch));
        cx.notify();
    }

    /// 전역 스킬의 목록. 쓰는 에이전트나 온 곳마다 묶는다.
    fn global_skills(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let find = self.settings.find.as_ref().map(|(input, _)| input);
        let text = find.map(|input| input.read(cx).text().trim().to_lowercase()).unwrap_or_default();
        let fits = |name: &SharedString, about: &SharedString| text.is_empty() || name.to_lowercase().contains(&text) || about.to_lowercase().contains(&text);
        let head = pane_head(say!("Global skills"), None, say!("Agents use them when they help, in any project"), theme)
            .map(|this| match find {
                Some(input) => this.child(
                    div()
                        .flex()
                        .flex_none()
                        .items_center()
                        .gap(px(8.))
                        .w(px(220.))
                        .h(px(30.))
                        .pl(px(10.))
                        .pr(px(3.))
                        .rounded(px(8.))
                        .border_1()
                        .border_color(theme.line_strong)
                        .text_size(px(13.))
                        .child(icon(SEARCH, 14., 2., theme.muted))
                        .child(div().flex_1().min_w_0().child(input.clone()))
                        .child(plain("skill-found", CLOSE, theme).size(px(24.)).on_click(cx.listener(|this, _, window, cx| {
                            this.settings.find = None;
                            this.focus.focus(window, cx);
                            cx.notify();
                        }))),
                ),
                None => this.child(plain("find-skill", SEARCH, theme).tooltip(|_, cx| Hint::view(say!("Find a skill"), cx)).on_click(cx.listener(|this, _, window, cx| this.find_skill(window, cx)))),
            })
            .child(primary("new-skill", true, theme).h(px(30.)).child(say!("New skill")).on_click(cx.listener(|this, _, window, cx| this.write_skill(None, window, cx))));

        let drafts = works.shelf.drafts.iter().filter(|draft| draft.at.is_empty() && fits(&draft.name, &draft.about)).enumerate().map(|(index, draft)| {
            self.card_row(&draft.key, &draft.name, &draft.about, &draft.note, index, theme, cx)
        }).collect::<Vec<_>>();
        // 어디서나 쓰는 것이 먼저, 한 폴더에서만 쓰는 것이 나중이다.
        let listed = works.shelf.skills.iter().filter(|skill| skill.at.is_empty() && fits(&skill.name, &skill.about));
        let (wide, narrow): (Vec<&Skill>, Vec<&Skill>) = listed.partition(|skill| skill.only.is_none());
        let mut groups: Vec<(&SharedString, Vec<&Skill>)> = vec![];
        for skill in wide.into_iter().chain(narrow) {
            match groups.iter_mut().find(|(group, _)| **group == skill.group) {
                Some((_, rows)) => rows.push(skill),
                None => groups.push((&skill.group, vec![skill])),
            }
        }
        let title = |text: SharedString, count: usize| {
            div()
                .flex()
                .items_center()
                .gap(px(7.))
                .h(px(28.))
                .text_size(px(13.))
                .font_weight(FontWeight::SEMIBOLD)
                .child(text)
                .child(div().font_weight(FontWeight::NORMAL).text_color(theme.faint).child(count.to_string()))
        };
        let empty = groups.is_empty() && drafts.is_empty();
        let column = div()
            .flex()
            .flex_col()
            .w_full()
            .max_w(px(CARD))
            .gap(px(24.))
            .when(!drafts.is_empty(), |this| this.child(div().flex().flex_col().gap(px(6.)).child(title(say!("Read these before agents use them").into(), drafts.len()).text_color(theme.tone_text(Tone::User))).child(list(theme).children(drafts))))
            .children(groups.into_iter().map(|(group, rows)| {
                let mark = rows[0].app.as_ref().and_then(|app| works.agents.iter().find(|agent| agent.name == *app)).map(|agent| logo(&agent.logo, 15.));
                // 내용이 다른 것은 하나씩 고르게 하고, 나머지는 한 번에 모을 수 있다.
                let easy = rows.iter().filter(|skill| skill.loose == Some(Loose::Gather)).map(|skill| skill.key.clone()).collect::<Vec<_>>();
                let all = (easy.len() > 1).then(|| {
                    chip(SharedString::from(format!("gather/{group}")), theme).h(px(28.)).text_size(px(12.5)).text_color(theme.muted).child(say!("Let every agent use all {n}", n = easy.len())).on_click(cx.listener(move |this, _, _, cx| this.look(easy.clone(), cx)))
                });
                let head = div().flex().items_center().gap(px(7.)).children(mark).child(title(group.clone(), rows.len()).flex_1()).children(all);
                div().flex().flex_col().gap(px(6.)).child(head).child(list(theme).children(rows.into_iter().enumerate().map(|(index, skill)| {
                    let group = SharedString::from(format!("row/{}", skill.key));
                    let changes = self.changes(skill, theme, cx).into_iter().map(|button| div().invisible().group_hover(group.clone(), |style| style.visible()).child(button)).collect::<Vec<_>>();
                    self.card_row(&skill.key, &skill.name, &skill.about, &skill.note, index, theme, cx).group(group.clone()).children(changes).children(self.gather_button(skill, theme, cx))
                })))
            }))
            .when(empty, |this| this.child(small(theme).child(if text.is_empty() { say!("There are no skills on this computer yet.") } else { say!("No matches") })));
        [Some(head.into_any_element()), self.bench_note(theme, cx), Some(scrolled("global-skills", column).into_any_element())].into_iter().flatten().collect()
    }

    /// 목록의 한 줄. 누르면 그 스킬을 읽는다.
    #[allow(clippy::too_many_arguments)]
    fn card_row(&self, key: &SharedString, name: &SharedString, about: &SharedString, note: &SharedString, index: usize, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let (hover, open) = (theme.tint(0.025, theme.panel), key.clone());
        div()
            .id(SharedString::from(format!("card/{key}")))
            .flex()
            .items_center()
            .gap(px(4.))
            .pl(px(16.))
            .pr(px(12.))
            .py(px(11.))
            .cursor_pointer()
            .when(index > 0, |this| this.border_t_1().border_color(theme.line))
            .hover(move |style| style.bg(hover))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .gap(px(1.))
                    .child(div().truncate().font_weight(FontWeight::SEMIBOLD).text_size(px(13.5)).child(name.clone()))
                    .child(small(theme).line_clamp(2).text_ellipsis().child(about.clone()))
                    .when(!note.is_empty(), |this| this.child(small(theme).text_color(theme.faint).child(note.clone()))),
            )
            .on_click(cx.listener(move |this, _, window, cx| this.view_skill(open.clone(), Then::Show, window, cx)))
    }

    /// 새 작업의 기본값. 프로젝트마다 다르게 고를 수 있고, 요청할 때 바꾼 것은 그 일에만 쓴다.
    fn work_defaults(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let hover = theme.tint(0.025, theme.panel);
        let rows = list(theme).children(ITEMS.iter().enumerate().map(|(index, Item { name, text, note, ways, now })| {
            let way = now(works.settings.of(None));
            let row = div()
                .id(*name)
                .flex()
                .items_center()
                .gap(px(11.))
                .min_h(px(42.))
                .px(px(16.))
                .py(px(8.))
                .text_size(px(13.5))
                .when(index > 0, |this| this.border_t_1().border_color(theme.line));
            let text = div().flex_1().min_w_0().child(words::say(text)).children(note.map(|note| small(theme).child(words::say(note))));
            if ways.len() > 2 {
                let all = ways.iter().enumerate().map(|(n, one)| segment((*name, n), way == one.way, words::say(one.name), theme).on_click(cx.listener(|this, _, _, _| this.set(None, name, one.way)))).collect::<Vec<_>>();
                return row.child(text).child(segments(theme).children(all));
            }
            let other = Way::from(way != Way::On);
            row.cursor_pointer().hover(move |style| style.bg(hover)).child(check(way == Way::On, theme)).child(text).on_click(cx.listener(move |this, _, _, _| this.set(None, name, other)))
        }));
        vec![
            pane_head(say!("New work defaults"), None, say!("Each project and each request can choose otherwise"), theme).into_any_element(),
            scrolled("work-defaults", div().w_full().max_w(px(CARD)).child(rows)).into_any_element(),
        ]
    }

    /// 말의 이름은 그 말로 적어, 읽지 못하는 말로 바꿔도 돌아올 수 있다.
    fn languages(&self, theme: &Theme, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let all = [None].into_iter().chain(Language::all().map(Some)).map(|language| (language, language.map_or(say!("Same as This Computer"), Language::name)));
        vec![
            pane_head(say!("Language"), None, say!("What this app speaks. Agents answer in the language you write in"), theme).into_any_element(),
            scrolled("languages", div().w_full().max_w(px(CARD)).child(choices("language", all, words::chosen(), |this, language, cx| this.speak(language, cx), theme, cx))).into_any_element(),
        ]
    }
}

/// 여럿 가운데 하나를 고르는 설정. 누르면 바로 바뀐다.
fn choices<T: Copy + PartialEq + 'static>(id: &'static str, all: impl IntoIterator<Item = (T, &'static str)>, chosen: T, choose: fn(&mut Desk, T, &mut Context<Desk>), theme: &Theme, cx: &mut Context<Desk>) -> Div {
    let hover = theme.tint(0.025, theme.panel);
    list(theme).children(all.into_iter().enumerate().map(|(index, (value, label))| {
        let on = chosen == value;
        div()
            .id((id, index))
            .flex()
            .items_center()
            .h(px(42.))
            .px(px(16.))
            .text_size(px(13.5))
            .cursor_pointer()
            .when(index > 0, |this| this.border_t_1().border_color(theme.line))
            .when(on, |this| this.font_weight(FontWeight::SEMIBOLD))
            .hover(move |style| style.bg(hover))
            .child(div().flex_1().child(label))
            .when(on, |this| this.child(icon(CHECK, 15., 2.4, theme.ink)))
            .on_click(cx.listener(move |this, _, _, cx| choose(this, value, cx)))
    }))
}
