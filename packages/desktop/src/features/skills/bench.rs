//! 스킬 하나를 읽고, 쓰고, 고치고, 모으는 판. 전역 스킬은 설정 화면(settings.rs)에서, 프로젝트의 스킬은 프로젝트 화면(context.rs)에서 이 판을 쓴다.
//! 원본은 공통 자리(.agents/skills)에 한 벌만 두고 모든 에이전트가 함께 쓴다. 찾고 옮기는 것은 다리(bridge/features/skills/skills.ts)가 한다.

use std::{collections::HashMap, path::Path, sync::Arc};

use gpui::{AnyElement, App, Context, Div, Entity, Focusable, FontWeight, MouseButton, MouseDownEvent, Pixels, Point, SharedString, Stateful, Subscription, Window, anchored, deferred, div, point, prelude::*, px};

use crate::{
    app::Desk,
    features::{
        projects::wire::Project,
        results::page::Seen,
        skills::wire::{Command, GatherItem, Gathering, LookAt, Loose, Reading, ShelfWork, Shelved, Skill, SkillDraft, SkillHome},
    },
    lib::{
        input::{Input, Submitted},
        parts::{button, check, chip, dropdown, icon, menu, menu_item, menu_rule, over, pane_head, plain, primary, sheet, BACK, BOOK, CHEVRON, GLOBE, Hint, OUT, PENCIL, PLUS, SLIDERS, TRASH},
        theme::{mix, MONO, Theme},
        wire::{BlockKind, Page, Tone},
    },
    wire::Works,
};

/// 글을 읽고 쓰는 폭
const PROSE: f32 = 640.;
/// 프로젝트 화면에서 접지 않고 보일 스킬
const MANY: usize = 8;

/// 이름은 어느 말에서나 영어 소문자로 쓴다.
const SAMPLE: &str = "release-notes";

/// 직접 쓰거나 고치는 스킬.
struct Form {
    /// 고치는 스킬. 없으면 새 스킬이다.
    key: Option<SharedString>,
    name: Entity<Input>,
    about: Entity<Input>,
    text: Entity<Input>,
    /// 처음 글
    was: String,
    /// 알릴 때 쓰여 있던 글. 더 고치면 알린 것을 거둔다.
    warned: Option<String>,
    _watch: [Subscription; 6],
}

impl Form {
    fn written(&self, cx: &App) -> String {
        [&self.name, &self.about, &self.text].map(|input| input.read(cx).text().to_string()).join("\0")
    }
}

/// 연 스킬을 읽고 나서 할 일. 읽은 그 내용만 고치고 지울 수 있다.
#[derive(Clone, Copy, PartialEq)]
pub enum Then {
    Show,
    Edit,
    Toss,
}

/// 판의 상태. 자리(설정 화면, 프로젝트)마다 하나씩 두어 쓰던 글이 다른 화면에 다녀와도 남는다.
#[derive(Default)]
pub struct Bench {
    /// 보고 있는 스킬이나 초안
    key: Option<SharedString>,
    reading: Option<Reading>,
    pub seen: Seen,
    then: Option<Then>,
    /// 지울지 묻는 중이다.
    tossing: bool,
    form: Option<Form>,
    gathering: Option<Gathering>,
    /// 내용이 다른 스킬에서 남기기로 고른 자리
    keep: HashMap<SharedString, SharedString>,
    /// 새 스킬이나 초안을 둘 곳. 고르지 않았으면 읽는 초안의 자리나 첫 자리.
    home: Option<SharedString>,
    choosing_home: bool,
    /// 접힌 스킬까지 모두 보인다.
    wide: bool,
    /// 스킬을 더하는 목록이 뜬 자리
    pub adding: Option<Point<Pixels>>,
    busy: bool,
    /// 마지막으로 한 일의 결과나 실패한 까닭
    note: Option<(bool, SharedString)>,
}

impl Bench {
    /// 판에 보일 것이 있는가.
    pub fn shows(&self) -> bool {
        self.key.is_some() || self.form.is_some() || self.gathering.is_some()
    }

    /// 쓰던 글은 두고 보던 것을 접는다.
    pub fn close(&mut self) {
        let form = self.form.take();
        *self = Self { form, wide: self.wide, busy: self.busy, ..Self::default() };
    }

    fn turn(&mut self, key: SharedString, then: Then) {
        self.close();
        self.seen.turn_to(Some(key.clone()));
        (self.key, self.then) = (Some(key), Some(then));
    }
}

/// 둘 곳이나 스킬이 이 자리의 것인가. spot이 비었으면 설정 화면이다.
fn belongs(at: &[SharedString], spot: &SharedString) -> bool {
    if spot.is_empty() { at.is_empty() } else { at.contains(spot) }
}

impl Desk {
    /// 지금 화면의 판이 있는 자리: 프로젝트의 id, 설정 화면이면 빈 글.
    fn spot(&self) -> SharedString {
        if self.settings.open { "".into() } else { self.binder.project.clone() }
    }

    pub fn bench(&self) -> Option<&Bench> {
        self.benches.get(&self.spot())
    }

    pub fn bench_mut(&mut self) -> &mut Bench {
        self.benches.entry(self.spot()).or_default()
    }

    /// 판에 스킬이 보이고 있는가.
    pub fn on_bench(&self) -> bool {
        (self.settings.open || self.on_binder()) && self.bench().is_some_and(Bench::shows)
    }

    /// 다리가 이미 보낸 글은 앞서 쓰던 말이라 접는다. 쓰던 스킬은 남는다.
    pub fn forget_shelf_words(&mut self) {
        self.benches.values_mut().for_each(Bench::close);
    }

    /// 에이전트가 쓴 초안을 그 프로젝트의 화면에서 읽는다. 프로젝트의 폴더에서 쓴 것이 아니면 설정 화면에서 읽는다.
    pub fn read_draft(&mut self, key: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        let at = self.works.shelf.drafts.iter().find(|draft| draft.key == *key).map(|draft| draft.at.clone()).unwrap_or_default();
        let working = self.works.groups.iter().flat_map(|group| &group.works).find(|work| work.key == self.works.at).map(|work| &work.project);
        match working.filter(|project| at.contains(project)).or(at.first()).cloned() {
            Some(project) => self.open_binder(project, None, window, cx),
            None => self.open_settings(window, cx),
        }
        self.view_skill(key.clone(), Then::Show, window, cx);
    }

    pub fn view_skill(&mut self, key: SharedString, then: Then, window: &mut Window, cx: &mut Context<Self>) {
        if !self.set_down(cx) {
            return;
        }
        self.unpick(cx);
        self.bench_mut().turn(key.clone(), then);
        self.send(Command::Read { key });
        self.focus.focus(window, cx);
        cx.notify();
    }

    pub fn opened(&mut self, reading: Reading, window: &mut Window, cx: &mut Context<Self>) {
        let here = self.spot();
        // 두 화면에서 같은 스킬을 보고 있을 수 있다. 지금 화면의 것이 먼저다.
        let of = |bench: &Bench| bench.key.as_ref() == Some(&reading.key);
        let Some(spot) = Some(&here).filter(|spot| self.benches.get(*spot).is_some_and(of)).or_else(|| self.benches.iter().find(|(_, bench)| of(bench)).map(|(spot, _)| spot)).cloned() else { return };
        let bench = self.benches.entry(spot.clone()).or_default();
        let page = Page { path: reading.key.clone(), blocks: reading.page.clone(), rows: vec![], pictures: vec![], bytes: None, note: None };
        bench.seen.put(Arc::new(page));
        let then = bench.then.take();
        bench.tossing = then == Some(Then::Toss);
        bench.reading = Some(reading.clone());
        if spot == here && then == Some(Then::Edit) {
            let name = self.works.shelf.find(&reading.key).map(|skill| skill.name.clone()).unwrap_or_default();
            self.write_skill(Some((reading.key, name, reading.about, reading.body)), window, cx);
        }
        cx.notify();
    }

    /// 모으면 무엇이 바뀌는지 먼저 본다.
    pub fn look(&mut self, keys: Vec<SharedString>, cx: &mut Context<Self>) {
        if !self.set_down(cx) {
            return;
        }
        let bench = self.bench_mut();
        bench.note = None;
        let items = keys.into_iter().map(|key| LookAt { keep: bench.keep.get(&key).cloned(), key }).collect();
        self.send(Command::Look { items });
        cx.notify();
    }

    pub fn looked(&mut self, gathering: Gathering, cx: &mut Context<Self>) {
        self.bench_mut().gathering = Some(gathering);
        cx.notify();
    }

    fn keep(&mut self, key: &SharedString, place: SharedString, cx: &mut Context<Self>) {
        let bench = self.bench_mut();
        bench.keep.insert(key.clone(), place);
        let keys = bench.gathering.iter().flat_map(|gathering| &gathering.items).map(|item| item.key.clone()).collect();
        self.look(keys, cx);
    }

    fn shelve(&mut self, command: Command, cx: &mut Context<Self>) {
        let bench = self.bench_mut();
        (bench.busy, bench.note) = (true, None);
        self.send(command);
        cx.notify();
    }

    pub fn shelved(&mut self, shelved: Shelved, cx: &mut Context<Self>) {
        let spot = self.spot();
        let at = self.benches.iter().find(|(_, bench)| bench.busy).map_or(spot, |(at, _)| at.clone());
        let bench = self.benches.entry(at).or_default();
        bench.busy = false;
        // 저장한 것은 그 자리에서 이어서 읽는다. 열쇠는 둔 곳과 이름이다 (bridge/features/skills/skills.ts의 keyOf).
        let mut next = None;
        match (shelved.what, shelved.ok) {
            // 실패했으면 다시 봐야 한다. 그사이 파일이 바뀌었을 수 있다.
            (ShelfWork::Gather, _) => {
                bench.gathering = None;
                bench.keep.clear();
                next = bench.key.clone();
            }
            (ShelfWork::Write | ShelfWork::Amend | ShelfWork::Save, true) => {
                let form = bench.form.take();
                next = match form {
                    Some(Form { key: Some(key), .. }) => Some(key),
                    Some(form) => bench.home.as_ref().map(|home| format!("{home}\0{}", form.name.read(cx).text().trim()).into()),
                    None => bench.key.as_ref().zip(bench.home.as_ref()).and_then(|(key, home)| Some(format!("{home}\0{}", key.split('\0').next_back()?).into())),
                };
                bench.close();
            }
            (ShelfWork::Scrap | ShelfWork::Discard, true) | (ShelfWork::Read, _) => bench.close(),
            _ => {}
        }
        if let Some(key) = &next {
            bench.turn(key.clone(), Then::Show);
        }
        bench.note = (!shelved.note.is_empty()).then_some((shelved.ok, shelved.note));
        if let Some(key) = next {
            self.send(Command::Read { key });
        }
        cx.notify();
    }

    /// 쓰던 스킬이 있으면 먼저 저장하거나 그만두게 한다. 고친 것이 없으면 그냥 그만둔다.
    fn put_form_down(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(form) = self.bench_mut().form.as_ref() else { return true };
        let (now, same) = (form.written(cx), form.written(cx) == form.was);
        let bench = self.bench_mut();
        if same {
            bench.form = None;
        } else {
            bench.note = Some((false, say!("Save or cancel what you wrote here first.").into()));
            if let Some(form) = &mut bench.form {
                form.warned = Some(now);
            }
        }
        cx.notify();
        same
    }

    /// 판에서 쓰던 것을 모두 내려놓아도 되는가. 프로젝트 화면에서는 노트도 이 판에서 쓴다.
    pub fn set_down(&mut self, cx: &mut Context<Self>) -> bool {
        self.put_form_down(cx) && (self.settings.open || self.put_pen_down(cx))
    }

    /// 새 스킬을 쓰거나, 읽은 스킬(열쇠, 이름, 언제 쓰나, 안내)을 고친다.
    pub fn write_skill(&mut self, of: Option<(SharedString, SharedString, String, String)>, window: &mut Window, cx: &mut Context<Self>) {
        if !self.set_down(cx) {
            return;
        }
        self.unpick(cx);
        let name = cx.new(|cx| Input::new(SAMPLE, cx).line());
        let about = cx.new(|cx| Input::new(word!("Use when writing release notes for this app"), cx).line());
        let text = cx.new(|cx| Input::new(word!("What an agent should do, and what it would otherwise get wrong"), cx).fill());
        if let Some((_, called, when, body)) = &of {
            name.update(cx, |input, cx| input.set_text(called, window, cx));
            about.update(cx, |input, cx| input.set_text(when, window, cx));
            text.update(cx, |input, cx| input.set_text(body.trim(), window, cx));
        }
        if of.is_some() { &text } else { &name }.focus_handle(cx).focus(window, cx);
        let watch = |input: &Entity<Input>, cx: &mut Context<Self>| cx.observe(input, |this, _, cx| this.typed(cx));
        let next = |input: &Entity<Input>, next: &Entity<Input>, window: &mut Window, cx: &mut Context<Self>| {
            let next = next.clone();
            cx.subscribe_in(input, window, move |_, _, _: &Submitted, window, cx| next.focus_handle(cx).focus(window, cx))
        };
        let _watch = [watch(&name, cx), watch(&about, cx), watch(&text, cx), next(&name, &about, window, cx), next(&about, &text, window, cx), cx.subscribe_in(&text, window, |this, _, _: &Submitted, _, cx| this.save_form(cx))];
        let mut form = Form { key: of.map(|(key, ..)| key), name, about, text, was: String::new(), warned: None, _watch };
        form.was = form.written(cx);
        let bench = self.bench_mut();
        if form.key.is_none() {
            bench.close();
        }
        (bench.note, bench.form) = (None, Some(form));
        cx.notify();
    }

    fn typed(&mut self, cx: &mut Context<Self>) {
        if let Some(form) = self.bench().and_then(|bench| bench.form.as_ref())
            && form.warned.as_ref().is_some_and(|warned| *warned != form.written(cx))
        {
            let bench = self.bench_mut();
            bench.note = None;
            if let Some(form) = &mut bench.form {
                form.warned = None;
            }
        }
        cx.notify();
    }

    /// 여기서 새 스킬이나 초안을 둘 수 있는 곳. 초안은 어디에서 읽든 전역으로도 저장할 수 있다.
    fn homes<'a>(&self, works: &'a Works) -> Vec<&'a SkillHome> {
        let spot = self.spot();
        let homes = &works.shelf.homes;
        let global = homes.iter().find(|home| home.at.is_empty()).filter(|_| !spot.is_empty() && self.bench().is_some_and(|bench| bench.form.is_none()));
        homes.iter().filter(|home| belongs(&home.at, &spot)).chain(global).collect()
    }

    fn home(&self, works: &Works) -> Option<SharedString> {
        let bench = self.bench()?;
        let homes = self.homes(works);
        let read = bench.reading.as_ref().filter(|_| bench.form.is_none()).and_then(|reading| reading.home.clone());
        let listed = |key: &SharedString| homes.iter().any(|home| home.key == *key);
        bench.home.clone().or(read).filter(listed).or_else(|| homes.first().map(|home| home.key.clone()))
    }

    /// 비운 칸이 없는가.
    fn filled(&self, cx: &App) -> bool {
        let Some(bench) = self.bench().filter(|bench| !bench.busy) else { return false };
        bench.form.as_ref().is_some_and(|form| [&form.name, &form.about, &form.text].iter().all(|input| !input.read(cx).text().trim().is_empty()))
    }

    fn save_form(&mut self, cx: &mut Context<Self>) {
        let Some(home) = self.home(&self.works).filter(|_| self.filled(cx)) else { return };
        let bench = self.bench_mut();
        let Some(form) = &mut bench.form else { return };
        form.warned = Some(form.written(cx));
        let [name, about, text] = [&form.name, &form.about, &form.text].map(|input| input.read(cx).text().to_string());
        let command = match form.key.clone() {
            Some(key) => Command::Amend { key, about, text },
            None => Command::Write { home: home.clone(), name, about, text },
        };
        bench.home = Some(home);
        self.shelve(command, cx);
    }

    /// 에이전트에게 새 스킬을 써 달라고 한다.
    fn ask_skill(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let spot = self.spot();
        self.bench_mut().form = None;
        if !spot.is_empty() {
            self.pick_project(spot, cx);
        }
        self.ask_for(true, window, cx);
    }

    /// Esc: 펼친 것부터 하나씩 접는다. 고친 글은 버리지 않는다.
    pub fn dismiss_bench(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(bench) = self.benches.get_mut(&self.spot()) else { return false };
        cx.notify();
        if bench.adding.take().is_some() || std::mem::take(&mut bench.choosing_home) || std::mem::take(&mut bench.tossing) {
            return true;
        }
        if bench.form.is_some() {
            if self.put_form_down(cx) {
                self.focus.focus(window, cx);
            }
            return true;
        }
        if bench.gathering.take().is_some() {
            bench.keep.clear();
            return true;
        }
        let shown = bench.key.is_some();
        if shown {
            bench.close();
        }
        shown
    }

    /// 판에 그릴 것. 보고 있는 스킬이 없으면 None. width: 판의 폭.
    pub fn skill_pane(&self, works: &Works, width: f32, theme: &Theme, cx: &mut Context<Self>) -> Option<Vec<AnyElement>> {
        let bench = self.bench().filter(|bench| bench.shows())?;
        if let Some(gathering) = bench.gathering.as_ref().filter(|_| bench.form.is_none()) {
            return Some(vec![
                pane_head(say!("What will change"), None, "", theme).into_any_element(),
                scrolled("gathering", div().w_full().max_w(px(720.)).child(self.gathering(gathering, theme, cx))).into_any_element(),
                self.decide(gathering, bench.busy, theme, cx).into_any_element(),
            ]);
        }
        let note = self.bench_note(theme, cx);
        let [head, body] = match (&bench.form, &bench.key) {
            (Some(form), _) => self.form(form, works, theme, cx),
            (None, Some(key)) => match (works.shelf.drafts.iter().find(|draft| draft.key == *key), works.shelf.find(key)) {
                (Some(draft), _) => self.draft_page(draft, bench, works, theme, cx),
                (None, Some(skill)) => self.skill(skill, bench, width, theme, cx),
                // 다른 곳에서 지웠다.
                (None, None) => [self.pane_top(key.split('\0').next_back().unwrap_or_default().to_string().into(), None, "".into(), theme, cx).into_any_element(), scrolled("gone", small(theme).child(say!("This skill is no longer there."))).into_any_element()],
            },
            (None, None) => return None,
        };
        Some([Some(head), note, Some(body)].into_iter().flatten().collect())
    }

    /// 마지막으로 한 일의 결과. 누르면 접힌다.
    pub fn bench_note(&self, theme: &Theme, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (ok, note) = self.bench()?.note.clone()?;
        let close = cx.listener(|this, _: &gpui::ClickEvent, _, cx| {
            this.bench_mut().note = None;
            cx.notify();
        });
        let line = small(theme).id("bench-note").flex_none().mx(px(20.)).mt(px(12.)).px(px(12.)).py(px(8.)).rounded(px(8.)).text_color(theme.ink).cursor_pointer().bg(if ok { theme.sunken } else { mix(theme.fail, 0.1, theme.panel) }).on_click(close).child(note);
        Some(line.into_any_element())
    }

    /// 판의 윗줄. 설정 화면에서는 목록으로 돌아가는 단추가 앞에 온다.
    fn pane_top(&self, name: SharedString, mark: Option<&str>, about: SharedString, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let head = pane_head(name, mark, about, theme);
        if !self.settings.open {
            return head;
        }
        let back = plain("back", BACK, theme).tooltip(|_, cx| Hint::view(say!("Global skills"), cx)).on_click(cx.listener(|this, _, window, cx| {
            this.bench_mut().close();
            this.focus.focus(window, cx);
            cx.notify();
        }));
        div().flex().flex_none().items_center().border_b_1().border_color(theme.line).pl(px(10.)).child(back).child(head.flex_1().min_w_0().pl(px(6.)).border_b_0())
    }

    fn skill(&self, skill: &Skill, bench: &Bench, width: f32, theme: &Theme, cx: &mut Context<Self>) -> [AnyElement; 2] {
        let spot = self.spot();
        let here = belongs(&skill.at, &spot);
        let picked = skill.picked.contains(&spot);
        let (mark, about): (_, SharedString) = match (spot.is_empty(), here) {
            (true, _) if skill.note.is_empty() => (None, skill.group.clone()),
            (true, _) => (None, format!("{} · {}", skill.group, skill.note).into()),
            (_, true) if skill.own => (None, say!("Only for work in this project").into()),
            (_, true) => (None, skill.note.clone()),
            _ if picked => (Some(GLOBE), say!("Global skill. New work in this project always gets it").into()),
            _ => (Some(GLOBE), say!("Global skill. Agents use it when it helps").into()),
        };
        let head = self.pane_top(skill.name.clone(), mark, about, theme, cx);
        let head = if here {
            head.pr(px(10.)).children(self.gather_button(skill, theme, cx)).children(self.changes(skill, theme, cx))
        } else {
            let (key, name) = (skill.key.clone(), skill.name.clone());
            head.child(chip("pick-skill", theme).h(px(30.)).px(px(12.)).child(if picked { say!("Take out") } else { say!("Always use here") }).on_click(cx.listener(move |this, _, _, cx| {
                if picked {
                    this.bench_mut().close();
                }
                this.send(Command::Pick { project: this.spot(), name: name.clone(), on: !picked });
                cx.notify();
            })))
            .child(plain("skill-settings", SLIDERS, theme).tooltip(|_, cx| Hint::view(say!("Open in Settings"), cx)).on_click(cx.listener(move |this, _, window, cx| {
                this.open_settings(window, cx);
                this.view_skill(key.clone(), Then::Show, window, cx);
            })))
        };
        let Some(reading) = bench.reading.as_ref().filter(|reading| reading.key == skill.key) else { return [head.into_any_element(), div().flex_1().into_any_element()] };
        let Some(page) = &bench.seen.page else { return [head.into_any_element(), div().flex_1().into_any_element()] };
        // 글이 제목으로 시작하면 그 제목을, 아니면 이름을 크게 보인다.
        let first = page.blocks.first().filter(|block| block.kind == BlockKind::Heading && block.depth < 2);
        let title = first.map_or(skill.name.clone(), |block| block.runs.iter().map(|run| run.text.as_ref()).collect::<String>().into());
        let body = Page { path: page.path.clone(), blocks: page.blocks.iter().skip(first.is_some() as usize).cloned().collect(), rows: vec![], pictures: vec![], bytes: None, note: None };
        let before = div()
            .flex()
            .flex_col()
            .gap(px(8.))
            .pb(px(2.))
            .children(reading.notes.iter().map(|note| warning(note.clone(), theme)))
            .child(div().text_size(px(25.)).line_height(px(34.)).font_weight(FontWeight::BOLD).child(title))
            .child(div().text_color(theme.muted).child(skill.about.clone()));
        let after = div().mt(px(32.)).pt(px(14.)).border_t_1().border_color(theme.line).child(self.facts(reading, theme, cx));
        [head.into_any_element(), self.prose(&body, PROSE.min(width - 72.) + 72., Some(before), Some(after), theme, cx).into_any_element()]
    }

    fn facts(&self, reading: &Reading, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let path = reading.path.clone();
        let out = plain("open-skill", OUT, theme).tooltip(|_, cx| Hint::view(say!("Open its folder"), cx)).on_click(cx.listener(move |_, _, _, cx| cx.open_with_system(Path::new(path.as_ref()))));
        div().flex().items_center().gap(px(8.)).child(small(theme).min_w_0().truncate().child(reading.facts.clone())).child(out)
    }

    /// 고치기와 지우기. 목록의 줄과 판의 윗줄에서 함께 쓴다.
    pub fn changes(&self, skill: &Skill, theme: &Theme, cx: &mut Context<Self>) -> Vec<Stateful<Div>> {
        if !skill.mine {
            return vec![];
        }
        [("edit-skill", PENCIL, Then::Edit, say!("Edit")), ("toss-skill", TRASH, Then::Toss, say!("Delete…"))]
            .map(|(id, sign, then, hint)| {
                let key = skill.key.clone();
                plain(SharedString::from(format!("{id}/{key}")), sign, theme).tooltip(move |_, cx| Hint::view(hint, cx)).on_click(cx.listener(move |this, _, window, cx| {
                    cx.stop_propagation();
                    this.view_skill(key.clone(), then, window, cx);
                }))
            })
            .into()
    }

    /// 한 에이전트만 쓰거나 흩어진 것을 모두 쓰게 한다.
    pub fn gather_button(&self, skill: &Skill, theme: &Theme, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        let (loose, key) = (skill.loose?, skill.key.clone());
        let label = if loose == Loose::Choose { say!("Choose one…") } else { say!("Let every agent use it") };
        Some(button(SharedString::from(format!("gather/{key}")), theme).h(px(28.)).child(label).on_click(cx.listener(move |this, _, _, cx| {
            cx.stop_propagation();
            this.look(vec![key.clone()], cx);
        })))
    }

    /// 에이전트가 쓴 초안. 숨은 글이 없게 파일 그대로 보인다.
    fn draft_page(&self, draft: &SkillDraft, bench: &Bench, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> [AnyElement; 2] {
        let reading = bench.reading.as_ref().filter(|reading| reading.key == draft.key);
        let ready = draft.ready && !bench.busy && reading.is_some();
        let (save, discard) = (draft.key.clone(), draft.key.clone());
        let head = self
            .pane_top(draft.name.clone(), None, draft.note.clone(), theme, cx)
            .pr(px(10.))
            .gap(px(8.))
            .child(chip("discard", theme).h(px(30.)).px(px(12.)).text_color(theme.muted).child(say!("Discard")).on_click(cx.listener(move |this, _, _, cx| this.shelve(Command::Discard { key: discard.clone() }, cx))))
            .child(primary("save", ready, theme).h(px(30.)).child(say!("Save")).when(ready, |this| {
                this.on_click(cx.listener(move |this, _, _, cx| {
                    if let Some(home) = this.home(&this.works) {
                        this.bench_mut().home = Some(home.clone());
                        this.shelve(Command::Save { key: save.clone(), home }, cx);
                    }
                }))
            }));
        let body = reading.map(|reading| {
            div()
                .flex()
                .flex_col()
                .w_full()
                .max_w(px(720.))
                .gap(px(12.))
                .child(div().text_size(px(13.5)).child(say!("Read this before agents use it.")))
                .child(div().flex().items_center().gap(px(8.)).child(small(theme).child(say!("Save it for"))).child(self.home_picker(works, theme, cx)).child(div().flex_1()).child(self.facts(reading, theme, cx)))
                .children(reading.notes.iter().map(|note| warning(note.clone(), theme)))
                .child(text_box("skill-text", &reading.text, theme))
        });
        [head.into_any_element(), scrolled("draft", div().w_full().flex().justify_center().children(body)).into_any_element()]
    }

    fn home_picker(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let (chosen, all) = (self.home(works), self.homes(works));
        let label = all.iter().find(|home| Some(&home.key) == chosen.as_ref()).map_or(say!("Choose").into(), |home| home.label.clone());
        let open = self.bench().is_some_and(|bench| bench.choosing_home);
        let homes = || {
            dropdown("homes", theme)
                .w(px(380.))
                .max_h(px(260.))
                .overflow_y_scroll()
                .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                    this.bench_mut().choosing_home = false;
                    cx.notify();
                }))
                .children(all.iter().map(|home| {
                    let key = home.key.clone();
                    menu_item(home.key.clone(), theme)
                        .child(div().flex_none().when(Some(&home.key) == chosen.as_ref(), |this| this.font_weight(FontWeight::SEMIBOLD)).child(home.label.clone()))
                        .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(theme.muted).child(home.about.clone()))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let bench = this.bench_mut();
                            (bench.home, bench.choosing_home) = (Some(key.clone()), false);
                            cx.notify();
                        }))
                }))
        };
        // 펼친 채로 단추를 누르면 목록 밖을 누른 것이라 접힌다. 단추까지 받으면 다시 펼쳐진다.
        div()
            .relative()
            .child(button("home", theme).h(px(28.)).child(label).child(icon(CHEVRON, 14., 2., theme.muted)).when(!open, |this| {
                this.on_click(cx.listener(|this, _, _, cx| {
                    this.bench_mut().choosing_home = true;
                    cx.notify();
                }))
            }))
            .when(open, |this| this.child(deferred(homes()).with_priority(1)))
    }

    fn form(&self, form: &Form, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> [AnyElement; 2] {
        let (fresh, ready) = (form.key.is_none(), self.filled(cx));
        let head = if fresh { pane_head(say!("New skill"), None, "", theme) } else { pane_head(form.name.read(cx).text().to_string(), None, say!("Editing"), theme) };
        let head = head
            .when(fresh, |this| this.child(chip("ask-skill", theme).h(px(30.)).px(px(12.)).text_color(theme.muted).child(say!("Ask an agent to write one")).on_click(cx.listener(|this, _, window, cx| this.ask_skill(window, cx)))))
            .child(chip("drop-form", theme).h(px(30.)).px(px(12.)).text_color(theme.muted).child(say!("Cancel")).on_click(cx.listener(|this, _, window, cx| {
                let bench = this.bench_mut();
                (bench.form, bench.note) = (None, None);
                this.focus.focus(window, cx);
                cx.notify();
            })))
            .child(primary("write", ready, theme).h(px(30.)).child(say!("Save")).when(ready, |this| this.on_click(cx.listener(|this, _, _, cx| this.save_form(cx)))));
        let label = |text: &'static str| small(theme).flex_none().w(px(76.)).child(text);
        let field = |text: &'static str, input: &Entity<Input>| {
            div().flex().items_start().gap(px(12.)).px(px(12.)).py(px(8.)).rounded(px(9.)).bg(theme.sunken).text_size(px(14.)).line_height(px(20.)).child(label(text).pt(px(1.))).child(div().flex_1().min_w_0().child(input.clone()))
        };
        let homes = fresh && self.homes(works).len() > 1;
        let body = div().flex_1().min_h_0().flex().justify_center().px(px(36.)).pt(px(20.)).child(
            div()
                .flex()
                .flex_col()
                .w_full()
                .max_w(px(PROSE))
                .h_full()
                .gap(px(8.))
                .children(fresh.then(|| field(say!("Name"), &form.name)))
                .child(field(say!("When to use"), &form.about))
                .when(homes, |this| this.child(div().flex().items_center().gap(px(12.)).px(px(12.)).child(label(say!("Save it for"))).child(self.home_picker(works, theme, cx))))
                .child(div().flex_1().min_h_0().px(px(12.)).pt(px(10.)).pb(px(12.)).text_size(px(14.5)).line_height(px(25.)).child(form.text.clone())),
        );
        [head.into_any_element(), body.into_any_element()]
    }

    /// 지울지 묻는 창.
    pub fn toss_skill(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let bench = self.bench().filter(|bench| bench.tossing && self.on_bench())?;
        let skill = works.shelf.find(bench.key.as_ref()?)?;
        let close = |this: &mut Self, cx: &mut Context<Self>| {
            this.bench_mut().tossing = false;
            cx.notify();
        };
        let key = skill.key.clone();
        let buttons = div()
            .flex()
            .justify_end()
            .gap(px(8.))
            .pt(px(8.))
            .child(button("cancel", theme).child(say!("Cancel")).on_click(cx.listener(move |this, _, _, cx| close(this, cx))))
            .child(button("toss-it", theme).border_color(theme.fail).text_color(theme.fail).child(say!("Delete")).on_click(cx.listener(move |this, _, _, cx| {
                close(this, cx);
                this.shelve(Command::Scrap { key: key.clone() }, cx);
            })));
        let warning = if self.settings.open { say!("Agents no longer use it, in any project. Its files move to a backup folder.") } else { say!("Agents no longer use it. Its files move to a backup folder.") };
        let card = sheet("tossing-skill", 440., theme)
            .on_mouse_down_out(cx.listener(move |this, _, _, cx| close(this, cx)))
            .child(div().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).child(say!("Delete the skill “{name}”?", name = skill.name)))
            .child(div().text_size(px(13.)).text_color(theme.muted).child(warning))
            .child(buttons);
        Some(over(card))
    }

    /// 프로젝트 화면의 파일 아래에 오는 것: 이 프로젝트의 스킬과, 전역에서 골라 온 스킬.
    pub fn project_skills(&self, project: &Project, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let bench = self.bench();
        let id = &project.id;
        let adding = bench.is_some_and(|bench| bench.adding.is_some());
        let add = plain("add-skill", PLUS, theme).size(px(26.)).when(adding, |this| this.bg(theme.tint(0.07, theme.bg))).when(!adding, |this| {
            this.tooltip(|_, cx| Hint::view(say!("Add a skill"), cx)).on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, event: &MouseDownEvent, _, cx| {
                    this.bench_mut().adding = Some(event.position + point(px(-16.), px(20.)));
                    cx.notify();
                }),
            )
        });
        let head = div().flex().flex_none().items_center().h(px(32.)).mt(px(18.)).mb(px(3.)).pl(px(10.)).child(div().flex_1().text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(theme.faint).child(say!("Skills"))).child(add);
        let drafts = works.shelf.drafts.iter().filter(|draft| draft.at.contains(id)).map(|draft| {
            let tag = div().flex_none().text_size(px(12.)).text_color(theme.tone_text(Tone::User)).child(say!("To read"));
            self.skill_line(&draft.key, &draft.name, Some(tag.into_any_element()), theme, cx)
        }).collect::<Vec<_>>();
        let own = works.shelf.skills.iter().filter(|skill| skill.at.contains(id));
        let picked = works.shelf.global().filter(|skill| skill.picked.contains(id));
        let rows = own.chain(picked).collect::<Vec<_>>();
        let wide = bench.is_some_and(|bench| bench.wide) || rows.len() <= MANY;
        let hidden = if wide { 0 } else { rows.len() - (MANY - 1) };
        let lines = rows.iter().take(rows.len() - hidden).map(|skill| self.skill_line(&skill.key, &skill.name, (!skill.at.contains(id)).then(|| icon(GLOBE, 14., 1.8, theme.faint).into_any_element()), theme, cx)).collect::<Vec<_>>();
        let quiet = |id: &'static str| {
            let hover = theme.ink;
            div().id(id).flex().flex_none().items_center().h(px(32.)).px(px(10.)).text_size(px(12.)).text_color(theme.faint).cursor_pointer().hover(move |style| style.text_color(hover))
        };
        let rest = works.shelf.global().filter(|skill| !skill.picked.contains(id)).count();
        let rest_line = match rest {
            0 => None,
            1 => Some(say!("Agents can also use 1 global skill").to_string()),
            n => Some(say!("Agents can also use {n} global skills", n = n)),
        };
        div()
            .flex()
            .flex_col()
            .flex_none()
            .gap(px(1.))
            .child(head)
            .children(drafts)
            .children(lines)
            .when(hidden > 0, |this| {
                this.child(quiet("more-skills").child(say!("{n} more", n = hidden)).on_click(cx.listener(|this, _, _, cx| {
                    this.bench_mut().wide = true;
                    cx.notify();
                })))
            })
            .children(rest_line.map(|line| quiet("global-skills").child(line).on_click(cx.listener(|this, _, window, cx| this.open_settings(window, cx)))))
    }

    fn skill_line(&self, key: &SharedString, name: &SharedString, tag: Option<AnyElement>, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let here = self.bench().is_some_and(|bench| bench.key.as_ref() == Some(key));
        let (hover, open) = (theme.tint(0.04, theme.bg), key.clone());
        div()
            .id(SharedString::from(format!("skill/{key}")))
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
            .child(icon(BOOK, 16., 1.8, if here { theme.ink } else { theme.muted }))
            .child(div().flex_1().min_w_0().truncate().child(name.clone()))
            .children(tag)
            .on_click(cx.listener(move |this, _, window, cx| this.view_skill(open.clone(), Then::Show, window, cx)))
    }

    /// 이 프로젝트의 새 일마다 챙겨 줄 전역 스킬을 고르거나, 이 프로젝트만의 스킬을 새로 쓴다.
    pub fn skill_menu_of(&self, project: &Project, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let at = self.bench()?.adding?;
        let close = |this: &mut Self, cx: &mut Context<Self>| {
            this.bench_mut().adding = None;
            cx.notify();
        };
        let id = project.id.clone();
        let rows = works.shelf.global().map(|skill| {
            let on = skill.picked.contains(&id);
            let (id, name) = (id.clone(), skill.name.clone());
            menu_item(SharedString::from(format!("always/{}", skill.key)), theme)
                .child(check(on, theme))
                .child(div().flex_none().max_w(px(170.)).truncate().child(name.clone()))
                .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(theme.muted).child(skill.about.clone()))
                .on_click(cx.listener(move |this, _, _, _| this.send(Command::Pick { project: id.clone(), name: name.clone(), on: !on })))
        });
        let rows = rows.collect::<Vec<_>>();
        let list = menu("add-skills", theme)
            .w(px(360.))
            .p(px(6.))
            .rounded(px(12.))
            .on_mouse_down_out(cx.listener(move |this, _, _, cx| close(this, cx)))
            .when(!rows.is_empty(), |this| {
                this.child(div().px(px(10.)).pt(px(5.)).pb(px(4.)).text_size(px(12.)).text_color(theme.faint).child(say!("Global skills to always use here")))
                    .child(div().id("always").max_h(px(300.)).overflow_y_scroll().children(rows))
                    .child(menu_rule(theme).mx(px(10.)))
            })
            .child(menu_item("own-skill", theme).child(icon(PLUS, 15., 2., theme.muted)).child(say!("New skill for this project only")).on_click(cx.listener(move |this, _, window, cx| {
                close(this, cx);
                this.write_skill(None, window, cx);
            })));
        Some(deferred(anchored().position(at).snap_to_window_with_margin(px(8.)).child(list)).with_priority(1))
    }

    /// 모으면 무엇이 어디로 가는지.
    fn gathering(&self, gathering: &Gathering, theme: &Theme, cx: &mut Context<Self>) -> Div {
        div()
            .flex()
            .flex_col()
            .gap(px(10.))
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
                        .child(text_box(format!("version/{}/{}", item.key, version.place), &version.text, theme).max_h(px(320.)).overflow_y_scroll())
                })))
            })
            .children(item.steps.iter().map(|step| small(theme).child(step.clone())))
            .children(item.notes.iter().map(|note| warning(note.clone(), theme)))
    }

    /// 모을지 정하는 줄. 목록이 길어도 늘 아래에 보인다.
    fn decide(&self, gathering: &Gathering, busy: bool, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let ready = gathering.ready > 0 && !busy;
        let label = match gathering.ready {
            0 => say!("Gather").to_string(),
            1 => say!("Gather {n} skill", n = 1),
            n => say!("Gather {n} skills", n = n),
        };
        div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(10.))
            .px(px(20.))
            .py(px(12.))
            .border_t_1()
            .border_color(theme.line)
            .child(small(theme).flex_1().min_w_0().mr(px(10.)).child(say!("Nothing has moved yet. Nothing is deleted: copies that are replaced go to a backup folder.")))
            .child(button("cancel", theme).child(say!("Cancel")).on_click(cx.listener(|this, _, _, cx| {
                let bench = this.bench_mut();
                bench.gathering = None;
                bench.keep.clear();
                cx.notify();
            })))
            .child(primary("gather", ready, theme).child(SharedString::from(label)).when(ready, |this| this.on_click(cx.listener(|this, _, _, cx| this.shelve(Command::Gather, cx)))))
    }
}

pub fn small(theme: &Theme) -> Div {
    div().text_size(px(12.5)).line_height(px(18.)).text_color(theme.muted)
}

pub fn list(theme: &Theme) -> Div {
    div().flex().flex_col().flex_none().rounded(px(12.)).border_1().border_color(theme.line).bg(theme.panel).overflow_hidden()
}

/// 판의 남은 자리를 다 쓰고, 넘치면 그 안에서 스크롤되는 것.
pub fn scrolled(id: &'static str, child: Div) -> Stateful<Div> {
    div().id(id).flex_1().min_h_0().overflow_y_scroll().child(div().flex().flex_col().items_center().px(px(36.)).pt(px(24.)).pb(px(48.)).child(child))
}

fn warning(text: SharedString, theme: &Theme) -> Div {
    small(theme).px(px(8.)).py(px(4.)).rounded(px(6.)).bg(mix(theme.fail, 0.08, theme.panel)).text_color(theme.ink).child(text)
}

/// 에이전트가 읽는 글 그대로.
fn text_box(id: impl Into<SharedString>, text: &SharedString, theme: &Theme) -> Stateful<Div> {
    div().id(id.into()).p(px(12.)).rounded(px(8.)).bg(theme.sunken).font_family(MONO).text_size(px(11.5)).line_height(px(17.)).child(text.clone())
}
