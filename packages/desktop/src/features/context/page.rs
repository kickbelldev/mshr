//! 프로젝트 화면: 그 프로젝트의 에이전트가 모두 함께 쓰는 폴더의 파일을 보고 고친다.
//! 폴더를 읽고 쓰는 것과 링크를 푸는 것은 백본(bridge/features/context/project-page.ts)이 한다.

use std::{collections::{HashMap, HashSet}, ops::Range, sync::Arc};

use gpui::{
    AnyElement, App, Context, Div, Entity, ExternalPaths, Focusable, FontWeight, MouseButton, MouseDownEvent, Pixels, Point, SharedString, Stateful, Subscription, Window, anchored, deferred, div, prelude::*, px,
};

use crate::{
    app::Desk,
    features::{
        context::wire::{Command, Filed, Found, Jotted, Leaf, Papers},
        projects::wire::Project,
    },
    lib::{
        files::sign_of,
        input::{Chosen, Input, Submitted},
        parts::{CHEVRON, CLOSE, FOLDER, LINK, NEW_FILE, NEXT, OUT, PENCIL, PLUS, SEARCH, SLIDERS, TOP, TRASH, Hint, button, chip, icon, lifted, logo, menu, menu_item, menu_rule, over, pane_head, plain, primary, rich, sheet},
        pick::OpenNote,
        theme::Theme,
        wire::{BlockKind, Kind},
    },
    reader::Seen,
    screen::Screen,
    titlebar,
    wire::Works,
};

const LIST: f32 = 250.;
/// 글을 읽고 쓰는 폭
const PROSE: f32 = 640.;
/// 링크를 쓸 때 한 번에 보일 파일
const OFFERS: usize = 6;
const MEMORY: &str = "memory";
const RULES: &str = "AGENTS.md";
const DRAFT: &str = word!("Look through this project and write AGENTS.md in its shared folder: what the project is, what every agent must keep to, and where to look things up. Keep it short, and leave out what you are not sure of.");

/// 고치거나 새로 쓰는 노트.
struct Pen {
    /// 없으면 새 노트다.
    path: Option<SharedString>,
    /// 고치기 전의 이름
    named: SharedString,
    /// 고치기 전의 글
    was: Option<String>,
    name: Entity<Input>,
    text: Entity<Input>,
    /// [[ 뒤에 쓰는 이름에 맞는 것
    offers: Vec<Offer>,
    /// Esc로 접은 링크의 자리
    hushed: Option<usize>,
    /// 알릴 것과 그때 쓰여 있던 글. 글을 더 고치면 더는 보이지 않는다.
    error: Option<(SharedString, String)>,
    sending: bool,
    _watch: [Subscription; 5],
}

impl Pen {
    fn written(&self, cx: &App) -> String {
        format!("{}\n{}", self.name.read(cx).text(), self.text.read(cx).text())
    }

    fn warn(&mut self, note: SharedString, cx: &App) {
        self.error = Some((note, self.written(cx)));
    }
}

/// kind가 없으면 아직 없는 노트다. name: 링크에 적을 이름.
#[derive(Clone, Debug, PartialEq)]
struct Offer {
    name: SharedString,
    kind: Option<Kind>,
}

struct Search {
    input: Entity<Input>,
    found: Option<Found>,
    _watch: Subscription,
}

#[derive(Default)]
pub struct Binder {
    pub(super) project: SharedString,
    papers: Option<Papers>,
    leaf: Option<Arc<Leaf>>,
    /// 고른 파일
    pub(super) seen: Seen,
    /// 백본이 고를 파일을 정한다. 끌어다 놓은 파일의 이름은 겹치면 달라진다.
    follow: bool,
    unfolded: HashSet<SharedString>,
    search: Option<Search>,
    /// 쓰던 글은 다른 화면에 다녀와도 남는다. 열쇠는 프로젝트.
    pens: HashMap<SharedString, Pen>,
    menu: Option<(Filed, Point<Pixels>)>,
    /// 지울지 묻고 있는 파일
    tossing: Option<Filed>,
}

impl Binder {
    fn pen(&self) -> Option<&Pen> {
        self.pens.get(&self.project)
    }

    /// 고른 파일이 든 폴더를 모두 펼친다.
    fn unfold(&mut self, path: &str) {
        self.unfolded.extend(path.match_indices('/').map(|(at, _)| SharedString::from(path[..at].to_string())));
    }

    fn turn_to(&mut self, path: SharedString) {
        self.unfold(&path);
        self.follow = false;
        if self.seen.path.as_ref() != Some(&path) {
            self.leaf = None;
            self.seen.turn_to(Some(path));
        }
    }
}

/// 이 이름을 쓰는 중에 보일 것. 이름이 같은 파일이 여럿이면 자리까지 적는다.
fn offers(files: &[Filed], own: Option<&SharedString>, query: &str) -> Vec<Offer> {
    let query = query.trim().to_lowercase();
    let far = |file: &&Filed| (!file.name.to_lowercase().starts_with(&query), &*file.path == RULES);
    let mut near = files.iter().filter(|file| Some(&file.path) != own && file.name.to_lowercase().contains(&query)).collect::<Vec<_>>();
    near.sort_by_key(far);
    let mut offers = near
        .iter()
        .take(OFFERS)
        .map(|file| {
            let alone = files.iter().filter(|other| other.name == file.name).count() == 1;
            Offer { name: if alone { file.name.clone() } else { file.path.trim_end_matches(".md").to_string().into() }, kind: Some(file.kind) }
        })
        .collect::<Vec<_>>();
    if !query.is_empty() && !files.iter().any(|file| file.name.to_lowercase() == query) {
        offers.push(Offer { name: query.into(), kind: None });
    }
    offers
}

/// 이 폴더 바로 아래의 것.
fn within<'a>(path: &'a str, folder: &str) -> Option<&'a str> {
    let rest = if folder.is_empty() { path } else { path.strip_prefix(folder)?.strip_prefix('/')? };
    (!rest.is_empty() && !rest.contains('/')).then_some(rest)
}

fn quiet(text: impl Into<SharedString>, theme: &Theme) -> Div {
    div().text_size(px(12.5)).line_height(px(20.)).text_color(theme.muted).child(text.into())
}

fn counted(n: usize, one: &'static str, many: impl FnOnce(usize) -> String) -> String {
    if n == 1 { one.to_string() } else { many(n) }
}

impl Desk {
    /// 다른 화면에 가리지 않은 프로젝트 화면을 보고 있는가.
    pub fn on_binder(&self) -> bool {
        self.screens.now() == Screen::Project
    }

    /// 이 프로젝트의 화면을 보고 있는가.
    pub fn on_binder_of(&self, project: &SharedString) -> bool {
        self.on_binder() && self.context.binder.project == *project
    }

    /// 열어 둔 프로젝트가 이 목록에 있는가. 다른 화면에 가렸어도 연 것이다.
    pub fn binder_in(&self, works: &Works) -> bool {
        self.screens.holds(Screen::Project) && works.projects.iter().any(|project| project.id == self.context.binder.project)
    }

    /// 이 프로젝트의 컨텍스트를 본다. path: 처음 볼 파일.
    pub fn open_binder(&mut self, project: SharedString, path: Option<SharedString>, window: &mut Window, cx: &mut Context<Self>) {
        self.board.close_menu();
        self.close_editor();
        self.leave_settings(window, cx);
        self.leave_composer(window, cx);
        let same = self.screens.holds(Screen::Project) && self.context.binder.project == project;
        self.screens.show(Screen::Project);
        if !same {
            let pens = std::mem::take(&mut self.context.binder.pens);
            self.context.binder = Binder { project: project.clone(), unfolded: [MEMORY.into()].into(), pens, ..Binder::default() };
            self.bench_mut().close();
        }
        // 쓰던 글이 있으면 그 파일로 돌아온다.
        let path = self.context.binder.pen().and_then(|pen| pen.path.clone()).or(path);
        if let Some(path) = &path {
            self.context.binder.turn_to(path.clone());
        }
        if !same || path.is_some() {
            self.send(Command::Context { id: Some(project), path });
        }
        self.unpick(cx);
        self.focus.focus(window, cx);
        cx.notify();
    }

    pub fn leave_binder(&mut self) {
        if self.screens.leave(Screen::Project) {
            self.send(Command::Context { id: None, path: None });
        }
    }

    pub fn papers(&mut self, papers: Papers, cx: &mut Context<Self>) {
        if papers.project != self.context.binder.project {
            return;
        }
        let here = self.context.binder.seen.path.as_ref().is_some_and(|path| papers.files.iter().any(|file| file.path == *path));
        let first = papers.files.first().map(|file| file.path.clone());
        self.context.binder.papers = Some(papers);
        if !here && !self.context.binder.follow && self.context.binder.pen().is_none() {
            match first {
                Some(path) => self.show_note(path),
                None => (self.context.binder.leaf, self.context.binder.seen) = (None, Seen::default()),
            }
        }
        cx.notify();
    }

    pub fn leaf(&mut self, leaf: Arc<Leaf>, cx: &mut Context<Self>) {
        if leaf.project != self.context.binder.project {
            return;
        }
        if self.context.binder.follow {
            self.context.binder.turn_to(leaf.page.path.clone());
        }
        if self.context.binder.seen.path.as_ref() == Some(&leaf.page.path) {
            self.context.binder.seen.put(leaf.page.clone());
            self.context.binder.leaf = Some(leaf);
            cx.notify();
        }
    }

    pub fn found(&mut self, found: Found, cx: &mut Context<Self>) {
        if let Some(search) = self.context.binder.search.as_mut().filter(|search| *search.input.read(cx).text() == *found.text) {
            search.found = Some(found);
            cx.notify();
        }
    }

    fn show_note(&mut self, path: SharedString) {
        self.context.binder.turn_to(path.clone());
        self.send(Command::Note { path });
    }

    /// 고치던 글이 있으면 먼저 저장하거나 그만두게 한다. 고친 것이 없으면 그냥 그만둔다.
    pub fn put_pen_down(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(pen) = self.context.binder.pens.get_mut(&self.context.binder.project) else { return true };
        let same = pen.text.read(cx).text() == pen.was.as_deref().unwrap_or_default() && (pen.name.read(cx).text() == &*pen.named || pen.path.is_none());
        if same {
            self.context.binder.pens.remove(&self.context.binder.project);
        } else {
            pen.warn(say!("Save or cancel what you wrote here first.").into(), cx);
        }
        cx.notify();
        same
    }

    fn choose_note(&mut self, path: SharedString, window: &mut Window, cx: &mut Context<Self>) {
        if self.context.binder.pen().is_some_and(|pen| pen.path.as_ref() == Some(&path)) || !self.set_down(cx) {
            return;
        }
        self.unpick(cx);
        self.bench_mut().close();
        self.show_note(path);
        self.focus.focus(window, cx);
        cx.notify();
    }

    /// 글에 든 노트의 링크를 눌렀다.
    pub fn open_note(&mut self, OpenNote { note, missing }: &OpenNote, window: &mut Window, cx: &mut Context<Self>) {
        if !self.on_binder() {
            return;
        }
        if *missing {
            return self.write_note(None, note, None, window, cx);
        }
        if self.context.binder.papers.as_ref().is_some_and(|papers| papers.folders.contains(note)) {
            self.context.binder.unfold(note);
            self.context.binder.unfolded.insert(note.clone());
            return cx.notify();
        }
        self.choose_note(note.clone(), window, cx);
    }

    /// path가 없으면 새 노트를 쓴다.
    fn write_note(&mut self, path: Option<SharedString>, name: &str, was: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        if !self.set_down(cx) {
            return;
        }
        self.unpick(cx);
        self.bench_mut().close();
        let title = cx.new(|cx| Input::new(word!("Name"), cx).line());
        title.update(cx, |input, cx| input.set_text(name, window, cx));
        let text = cx.new(|cx| Input::new(word!("What should agents know next time? Type [[ to link to another file."), cx).fill());
        text.update(cx, |input, cx| input.set_text(was.as_deref().unwrap_or_default(), window, cx));
        let first = if name.is_empty() { &title } else { &text };
        first.focus_handle(cx).focus(window, cx);
        let _watch = [
            cx.observe(&title, |_, _, cx| cx.notify()),
            cx.observe(&text, |this, _, cx| this.offer(cx)),
            cx.subscribe_in(&title, window, |this, _, _: &Submitted, window, cx| {
                if let Some(pen) = this.context.binder.pen() {
                    pen.text.focus_handle(cx).focus(window, cx);
                }
            }),
            cx.subscribe_in(&text, window, |this, _, _: &Submitted, _, cx| this.save_note(cx)),
            cx.subscribe_in(&text, window, |this, _, Chosen(at): &Chosen, window, cx| this.complete(*at, window, cx)),
        ];
        let pen = Pen { path, named: name.to_string().into(), was, name: title, text, offers: vec![], hushed: None, error: None, sending: false, _watch };
        self.context.binder.pens.insert(self.context.binder.project.clone(), pen);
        cx.notify();
    }

    /// 쓰고 있는 링크에 맞는 파일을 찾아 둔다.
    fn offer(&mut self, cx: &mut Context<Self>) {
        cx.notify();
        let files = self.context.binder.papers.as_ref().map_or(&[][..], |papers| &papers.files);
        let Some(pen) = self.context.binder.pens.get_mut(&self.context.binder.project) else { return };
        let input = pen.text.read(cx);
        let range = input.linking();
        if range.as_ref().map(|range| range.start) != pen.hushed {
            pen.hushed = None;
        }
        let now = range.filter(|_| pen.hushed.is_none()).map(|range| offers(files, pen.path.as_ref(), &input.text()[range])).unwrap_or_default();
        let fresh = now != pen.offers;
        let count = now.len();
        pen.offers = now;
        pen.text.update(cx, |input, cx| input.offer(count, fresh, cx));
    }

    fn complete(&mut self, at: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(pen) = self.context.binder.pen() else { return };
        let (Some(offer), Some(range)) = (pen.offers.get(at), pen.text.read(cx).linking()) else { return };
        // 새 노트의 이름은 쓴 그대로 둔다. offers의 이름은 견주려고 소문자로 바꾼 것이다.
        let name = if offer.kind.is_some() { offer.name.to_string() } else { pen.text.read(cx).text()[range.clone()].trim().to_string() };
        pen.text.clone().update(cx, |input, cx| {
            input.link(range, &name, window, cx);
            input.focus_handle(cx).focus(window, cx);
        });
    }

    /// Esc: 펼친 것부터 하나씩 접는다. 고친 글은 버리지 않는다.
    pub fn dismiss_binder(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if !self.on_binder() {
            return false;
        }
        cx.notify();
        if self.dismiss_bench(window, cx) {
            return true;
        }
        let binder = &mut self.context.binder;
        if binder.menu.take().is_some() || binder.tossing.take().is_some() {
            return true;
        }
        if let Some(pen) = binder.pens.get_mut(&binder.project).filter(|pen| !pen.offers.is_empty()) {
            pen.hushed = pen.text.read(cx).linking().map(|range| range.start);
            self.offer(cx);
            return true;
        }
        if self.context.binder.search.take().is_some() || self.context.binder.pen().is_some() && self.put_pen_down(cx) {
            self.focus.focus(window, cx);
        }
        true
    }

    fn save_note(&mut self, cx: &mut Context<Self>) {
        let Some(pen) = self.context.binder.pens.get_mut(&self.context.binder.project).filter(|pen| !pen.sending) else { return };
        (pen.sending, pen.error) = (true, None);
        let jot = Command::Jot { path: pen.path.clone(), name: pen.name.read(cx).text().to_string(), text: pen.text.read(cx).text().to_string(), was: pen.was.clone() };
        self.send(jot);
        cx.notify();
    }

    pub fn jotted(&mut self, jotted: Jotted, window: &mut Window, cx: &mut Context<Self>) {
        cx.notify();
        if jotted.ok {
            self.context.binder.pens.remove(&self.context.binder.project);
            self.context.binder.turn_to(jotted.path);
            return self.focus.focus(window, cx);
        }
        let Some(pen) = self.context.binder.pens.get_mut(&self.context.binder.project) else { return };
        pen.sending = false;
        pen.warn(jotted.note, cx);
        // 그새 고친 글이 있는 것을 알렸으니, 다시 저장하면 그 위에 쓴다.
        if jotted.now.is_some() {
            pen.was = jotted.now;
        }
    }

    /// 이 폴더에 끌어다 놓은 파일을 넣는다.
    fn receive<E: InteractiveElement>(&self, place: E, under: SharedString, theme: &Theme, cx: &mut Context<Self>) -> E {
        let over = theme.tint(0.05, theme.bg);
        place.drag_over::<ExternalPaths>(move |style, _, _, _| style.bg(over)).on_drop(cx.listener(move |this, dropped: &ExternalPaths, _, cx| {
            let files = dropped.paths().iter().map(|path| path.to_string_lossy().into_owned()).collect();
            // 쓰던 글이 있으면 넣기만 하고 보던 것을 그대로 둔다.
            this.context.binder.follow = this.set_down(cx);
            if this.context.binder.follow {
                this.bench_mut().close();
            }
            if let Some(pen) = this.context.binder.pens.get_mut(&this.context.binder.project) {
                pen.error = None;
            }
            this.send(Command::Drop { files, under: under.clone() });
        }))
    }

    pub fn binder_page(&self, works: &Works, width: f32, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let binder = &self.context.binder;
        let Some(project) = works.projects.iter().find(|project| project.id == binder.project) else { return div().flex_1().into_any_element() };
        let page = div().id("binder").relative().flex().flex_col().flex_1().min_w_0().h_full().child(self.binder_head(project, works, theme, cx)).child(
            div().flex().flex_1().min_h_0().child(self.paper_list(project, works, theme, cx)).child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .mr(px(12.))
                    .mb(px(12.))
                    .rounded(px(14.))
                    .border_1()
                    .border_color(theme.line)
                    .bg(theme.panel)
                    .overflow_hidden()
                    .children(self.skill_pane(works, width - LIST - 14., theme, cx).unwrap_or_else(|| self.bench_note(theme, cx).into_iter().chain(self.paper(project, width - LIST - 14., theme, window, cx)).collect())),
            ),
        );
        self.receive(page, "".into(), theme, cx)
            .children(self.notice(theme, cx))
            .children(binder.menu.as_ref().map(|(file, at)| self.paper_menu(file, *at, theme, cx)))
            .children(self.skill_menu_of(project, works, theme, cx))
            .into_any_element()
    }

    fn binder_head(&self, project: &Project, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let folders = match project.folders.len() {
            0 => say!("No folders").to_string(),
            n => counted(n, say!("1 folder"), |n| say!("{n} folders", n = n)),
        };
        let own = |group: &crate::features::board::wire::Group| group.id == project.id;
        let listed = works.groups.iter().flat_map(|group| &group.works).filter(|work| work.project == project.id).count();
        let count = listed + works.groups.iter().filter(|group| own(group)).map(|group| group.more + group.archive.as_ref().map_or(0, |archive| archive.count)).sum::<usize>();
        let about = if count == 0 { folders } else { format!("{folders} · {}", counted(count, say!("1 piece of work"), |n| say!("{n} pieces of work", n = n))) };
        let (edit, id) = (project.clone(), project.id.clone());
        let bar = div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(12.))
            .h(px(TOP))
            .pl(px(24.))
            .pr(px(16.))
            .child(div().min_w_0().truncate().text_size(px(14.5)).font_weight(FontWeight::SEMIBOLD).child(project.name.clone()))
            .child(div().flex_1().min_w_0().truncate().text_size(px(12.5)).text_color(theme.faint).child(about))
            .child(chip("project-settings", theme).block_mouse_except_scroll().text_color(theme.muted).child(icon(SLIDERS, 16., 1.8, theme.muted)).child(say!("Project settings")).on_click(cx.listener(move |this, _, window, cx| this.edit_project(&edit, window, cx))))
            .child(primary("project-work", true, theme).block_mouse_except_scroll().child(say!("New work")).on_click(cx.listener(move |this, _, window, cx| this.compose_in(id.clone(), window, cx))));
        titlebar::grip(bar, cx)
    }

    fn paper_list(&self, project: &Project, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let binder = &self.context.binder;
        let small = |id: &'static str, path: &str| plain(id, path, theme).size(px(26.));
        let head = div().flex().flex_none().items_center().gap(px(2.)).h(px(32.)).mb(px(4.)).pl(px(10.));
        let head = match &binder.search {
            Some(search) => head
                .pr(px(2.))
                .gap(px(8.))
                .rounded(px(8.))
                .border_1()
                .border_color(theme.line_strong)
                .bg(theme.panel)
                .text_size(px(13.))
                .child(icon(SEARCH, 14., 2., theme.muted))
                .child(div().flex_1().min_w_0().child(search.input.clone()))
                .child(small("papers-found", CLOSE).size(px(24.)).on_click(cx.listener(|this, _, window, cx| {
                    this.context.binder.search = None;
                    this.focus.focus(window, cx);
                    cx.notify();
                }))),
            None => head
                .child(div().flex_1().text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(theme.faint).child(say!("Context")))
                .child(small("find-paper", SEARCH).tooltip(|_, cx| Hint::view(say!("Search in the files"), cx)).on_click(cx.listener(|this, _, window, cx| this.search_papers(window, cx))))
                .child(small("new-note", NEW_FILE).tooltip(|_, cx| Hint::view(say!("New note"), cx)).on_click(cx.listener(|this, _, window, cx| this.write_note(None, "", None, window, cx))))
                .child(small("open-context", OUT).tooltip(|_, cx| Hint::view(say!("Open its folder"), cx)).on_click(cx.listener(|this, _, _, _| this.send(Command::Outside { path: None })))),
        };
        let rows = match (&binder.search, &binder.papers) {
            (Some(search), _) => match &search.found {
                Some(found) if found.hits.is_empty() && !found.text.trim().is_empty() => vec![div().p(px(10.)).text_size(px(13.)).text_color(theme.muted).child(say!("No matching files")).into_any_element()],
                Some(found) => found.hits.iter().map(|file| self.paper_row(file, 0, theme, cx).into_any_element()).collect(),
                None => vec![],
            },
            (None, Some(papers)) => self.shelf_of(papers, "", 0, theme, cx),
            _ => vec![],
        };
        div()
            .flex()
            .flex_col()
            .flex_none()
            .w(px(LIST))
            .h_full()
            .pt(px(4.))
            .pl(px(14.))
            .pr(px(12.))
            .child(head)
            .child(div().id("papers").flex().flex_col().flex_1().min_h_0().gap(px(1.)).pb(px(16.)).overflow_y_scroll().children(rows).when(binder.search.is_none(), |this| this.child(self.project_skills(project, works, theme, cx))))
    }

    /// 한 폴더의 것: 규칙, 폴더(메모리가 먼저), 파일.
    fn shelf_of(&self, papers: &Papers, folder: &str, depth: usize, theme: &Theme, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let files = papers.files.iter().filter(|file| within(&file.path, folder).is_some()).collect::<Vec<_>>();
        let (rules, files): (Vec<_>, Vec<_>) = files.into_iter().partition(|file| &*file.path == RULES);
        let mut folders = papers.folders.iter().filter(|path| within(path, folder).is_some()).collect::<Vec<_>>();
        folders.sort_by_key(|path| &***path != MEMORY);
        let mut rows = rules.into_iter().map(|file| self.paper_row(file, depth, theme, cx).into_any_element()).collect::<Vec<_>>();
        for path in folders {
            let open = self.context.binder.unfolded.contains(path);
            let count = papers.files.iter().filter(|file| file.path.starts_with(&format!("{path}/"))).count();
            rows.push(self.folder_row_of(path, open, count, depth, theme, cx).into_any_element());
            if open {
                rows.extend(self.shelf_of(papers, path, depth + 1, theme, cx));
            }
        }
        rows.extend(files.into_iter().map(|file| self.paper_row(file, depth, theme, cx).into_any_element()));
        rows
    }

    fn folder_row_of(&self, path: &SharedString, open: bool, count: usize, depth: usize, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let name = path.rsplit('/').next().unwrap_or_default().to_string();
        let (hover, key) = (theme.tint(0.04, theme.bg), path.clone());
        let row = div()
            .id(SharedString::from(format!("folder/{path}")))
            .flex()
            .flex_none()
            .items_center()
            .gap(px(9.))
            .h(px(32.))
            .pl(px(10. + depth as f32 * 20.))
            .pr(px(10.))
            .rounded(px(8.))
            .text_size(px(13.))
            .cursor_pointer()
            .hover(move |style| style.bg(hover))
            .child(icon(FOLDER, 16., 1.8, theme.muted))
            .child(div().flex_1().min_w_0().truncate().child(name))
            .when(!open && count > 0, |this| this.child(div().text_size(px(11.5)).text_color(theme.faint).child(count.to_string())))
            .when(count > 0, |this| this.child(icon(if open { CHEVRON } else { NEXT }, 14., 2., theme.faint)))
            .on_click(cx.listener(move |this, _, _, cx| {
                if !this.context.binder.unfolded.remove(&key) {
                    this.context.binder.unfolded.insert(key.clone());
                }
                cx.notify();
            }));
        self.receive(row, path.clone(), theme, cx)
    }

    fn paper_row(&self, file: &Filed, depth: usize, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let here = !self.on_bench() && self.context.binder.seen.path.as_ref() == Some(&file.path) && self.context.binder.pen().is_none_or(|pen| pen.path.is_some());
        let (hover, path, of) = (theme.tint(0.04, theme.bg), file.path.clone(), file.clone());
        let line = file.line.clone().map(|line| div().truncate().text_size(px(12.)).line_height(px(17.)).text_color(theme.muted).child(line));
        div()
            .id(SharedString::from(format!("paper/{}", file.path)))
            .flex()
            .flex_none()
            .items_start()
            .gap(px(9.))
            .py(px(6.))
            .pl(px(10. + depth as f32 * 20.))
            .pr(px(10.))
            .rounded(px(8.))
            .text_size(px(13.))
            .cursor_pointer()
            .map(|this| if here { this.bg(theme.tint(0.065, theme.bg)).font_weight(FontWeight::SEMIBOLD) } else { this.hover(move |style| style.bg(hover)) })
            .child(icon(sign_of(file.kind), 16., 1.8, if here { theme.ink } else { theme.muted }).mt(px(2.)))
            .child(div().flex_1().min_w_0().child(div().truncate().child(file.name.clone())).children(line.map(|line| line.font_weight(FontWeight::NORMAL))))
            .on_click(cx.listener(move |this, _, window, cx| this.choose_note(path.clone(), window, cx)))
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, event: &MouseDownEvent, _, cx| {
                    this.context.binder.menu = Some((of.clone(), event.position));
                    cx.notify();
                }),
            )
    }

    fn search_papers(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let input = cx.new(|cx| Input::new(word!("Search in the files"), cx).line());
        let _watch = cx.observe(&input, |this, input, cx| {
            let text = input.read(cx).text().to_string();
            let asked = this.context.binder.search.as_ref().and_then(|search| search.found.as_ref()).is_some_and(|found| *found.text == *text);
            if !asked {
                this.send(Command::Hunt { text });
            }
        });
        input.focus_handle(cx).focus(window, cx);
        self.context.binder.search = Some(Search { input, found: None, _watch });
        cx.notify();
    }

    fn paper_menu(&self, file: &Filed, at: Point<Pixels>, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let (path, gone) = (file.path.clone(), file.clone());
        let list = menu("paper-menu", theme)
            .min_w(px(200.))
            .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                this.context.binder.menu = None;
                cx.notify();
            }))
            .child(menu_item("outside", theme).child(icon(OUT, 15., 2., theme.muted)).child(say!("Open in another app")).on_click(cx.listener(move |this, _, _, cx| {
                this.context.binder.menu = None;
                this.send(Command::Outside { path: Some(path.clone()) });
                cx.notify();
            })))
            .child(menu_rule(theme))
            .child(menu_item("toss", theme).text_color(theme.fail).child(icon(TRASH, 15., 2., theme.fail)).child(say!("Delete…")).on_click(cx.listener(move |this, _, _, cx| {
                this.context.binder.menu = None;
                this.context.binder.tossing = Some(gone.clone());
                cx.notify();
            })));
        deferred(anchored().position(at).snap_to_window_with_margin(px(8.)).child(list)).with_priority(1)
    }

    /// 파일을 지울지 묻는 창.
    pub fn toss_sheet(&self, theme: &Theme, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let file = self.context.binder.tossing.as_ref().filter(|_| self.on_binder())?;
        let close = |this: &mut Self, cx: &mut Context<Self>| {
            this.context.binder.tossing = None;
            cx.notify();
        };
        let path = file.path.clone();
        let buttons = div()
            .flex()
            .justify_end()
            .gap(px(8.))
            .pt(px(8.))
            .child(button("cancel", theme).child(say!("Cancel")).on_click(cx.listener(move |this, _, _, cx| close(this, cx))))
            .child(button("toss-it", theme).border_color(theme.fail).text_color(theme.fail).child(say!("Delete")).on_click(cx.listener(move |this, _, _, cx| {
                if this.context.binder.pen().is_some_and(|pen| pen.path.as_ref() == Some(&path)) {
                    this.context.binder.pens.remove(&this.context.binder.project);
                }
                this.send(Command::Toss { path: path.clone() });
                close(this, cx);
            })));
        let card = sheet("tossing", 440., theme)
            .on_mouse_down_out(cx.listener(move |this, _, _, cx| close(this, cx)))
            .child(div().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).child(say!("Delete the file “{name}”?", name = file.name)))
            .child(div().text_size(px(13.)).text_color(theme.muted).child(say!("Agents will not find it any more, and links to it lead nowhere. This cannot be undone.")))
            .child(buttons);
        Some(over(card))
    }

    /// 오른쪽 판: 고른 파일, 또는 고치는 글. width: 판의 폭.
    fn paper(&self, project: &Project, width: f32, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        if let Some(pen) = self.context.binder.pen() {
            let name = if pen.path.is_none() { say!("New note").into() } else { pen.named.clone() };
            let head = pane_head(name, None, if pen.path.is_none() { "" } else { say!("Editing") }, theme)
                .child(chip("cancel-note", theme).h(px(30.)).px(px(12.)).text_color(theme.muted).child(say!("Cancel")).on_click(cx.listener(|this, _, window, cx| {
                    this.context.binder.pens.remove(&this.context.binder.project);
                    this.focus.focus(window, cx);
                    cx.notify();
                })))
                .child(primary("save-note", !pen.sending, theme).h(px(30.)).child(say!("Save")).on_click(cx.listener(|this, _, _, cx| this.save_note(cx))));
            return vec![head.into_any_element(), self.pen_page(pen, theme, window, cx).into_any_element()];
        }
        let Some(leaf) = &self.context.binder.leaf else { return vec![] };
        let (page, kind) = (&leaf.page, leaf.kind);
        let about: SharedString = match &leaf.work {
            _ if leaf.rules => say!("Every agent reads this when it starts").into(),
            Some(work) => say!("Changed in {work}, {when}", work = work, when = leaf.when).into(),
            None => say!("Changed {when}", when = leaf.when).into(),
        };
        // 이름이 길어 줄이 잘려도 보이게 앞에 둔다.
        let about = if leaf.ahead { format!("{} · {about}", say!("Its code is not applied yet")).into() } else { about };
        let (path, name) = (page.path.clone(), leaf.name.clone());
        let edit = leaf.text.clone().filter(|_| kind == Kind::Doc || kind == Kind::Code).map(|text| {
            let path = path.clone();
            plain("edit-note", PENCIL, theme).tooltip(|_, cx| Hint::view(say!("Edit"), cx)).on_click(cx.listener(move |this, _, window, cx| this.write_note(Some(path.clone()), &name, Some(text.clone()), window, cx)))
        });
        let out = move |this: &mut Self| this.send(Command::Outside { path: Some(path.clone()) });
        let send = out.clone();
        let head = pane_head(leaf.name.clone(), None, about, theme)
            .children(edit)
            .child(plain("note-outside", OUT, theme).tooltip(|_, cx| Hint::view(say!("Open in another app"), cx)).on_click(cx.listener(move |this, _, _, _| send(this))));
        let back = (!leaf.back.is_empty()).then(|| self.backlinks(leaf, theme, cx));
        if leaf.rules && leaf.text.as_ref().is_some_and(|text| text.trim().is_empty()) {
            return vec![head.into_any_element(), self.no_rules(project, theme, cx).into_any_element()];
        }
        let note = page.note.clone().map(|note| div().flex_none().px(px(20.)).py(px(8.)).text_size(px(12.5)).text_color(theme.muted).child(note));
        let mut parts = vec![head.into_any_element()];
        parts.extend(note.map(|note| note.into_any_element()));
        let body = match kind {
            Kind::Table if !page.rows.is_empty() => self.grid(page, width, theme, cx),
            Kind::Image if !page.pictures.is_empty() => self.shot(&page.pictures[0], [width, f32::from(window.viewport_size().height) - 180.], theme),
            Kind::Doc | Kind::Code => {
                // 글에 제목이 없으면 파일의 이름이 제목이다.
                let titled = page.blocks.first().is_some_and(|block| block.kind == BlockKind::Heading) || leaf.rules || kind == Kind::Code;
                let title = (!titled).then(|| div().pb(px(2.)).text_size(px(25.)).line_height(px(34.)).font_weight(FontWeight::BOLD).child(leaf.name.clone()));
                parts.push(self.prose(page, PROSE.min(width - 72.) + 72., title, back, theme, cx).into_any_element());
                return parts;
            }
            Kind::File => self.closed(kind, &leaf.name, page.bytes, Some(out), theme, cx),
            _ => div().flex_1(),
        };
        parts.push(body.into_any_element());
        // 표와 그림은 판을 다 쓰므로 이어진 곳을 아래에 붙인다.
        parts.extend(back.map(|back| div().id("back").flex_none().max_h(px(220.)).overflow_y_scroll().px(px(20.)).pb(px(12.)).child(back.mt(px(0.)).pt(px(12.))).into_any_element()));
        parts
    }

    fn pen_page(&self, pen: &Pen, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> Div {
        let own = pen.path.as_deref() != Some(RULES);
        let links = self.context.binder.leaf.as_ref().filter(|leaf| Some(&leaf.page.path) == pen.path.as_ref()).map_or(0, |leaf| leaf.back.len());
        let renamed = own && pen.path.is_some() && links > 0 && pen.name.read(cx).text().trim() != &*pen.named;
        let title = own.then(|| {
            div().mx(px(-12.)).px(px(12.)).py(px(4.)).rounded(px(9.)).bg(theme.sunken).text_size(px(25.)).line_height(px(34.)).font_weight(FontWeight::BOLD).child(pen.name.clone())
        });
        let hint = renamed.then(|| {
            let text = if links == 1 { say!("The link in 1 file changes to the new name too").to_string() } else { say!("The links in {n} files change to the new name too", n = links) };
            div().flex().items_center().gap(px(7.)).pt(px(6.)).child(icon(LINK, 14., 1.8, theme.muted)).child(quiet(text, theme))
        });
        let error = pen.error.clone().filter(|(_, then)| *then == pen.written(cx)).map(|(error, _)| div().pt(px(8.)).text_size(px(13.)).text_color(theme.fail).child(error));
        let offers = pen.text.read(cx).linking().filter(|_| !pen.offers.is_empty() && pen.text.focus_handle(cx).is_focused(window)).and_then(|range| self.offer_list(pen, range, theme, cx));
        div().flex_1().min_h_0().flex().justify_center().px(px(36.)).pt(px(if own { 23. } else { 34. })).children(offers).child(
            div()
                .flex()
                .flex_col()
                .w_full()
                .max_w(px(PROSE))
                .h_full()
                .children(title)
                .children(hint)
                .children(error)
                .child(div().flex_1().min_h_0().pt(px(if own { 14. } else { 0. })).pb(px(12.)).text_size(px(14.5)).line_height(px(27.)).child(pen.text.clone())),
        )
    }

    /// 쓰고 있는 [[ 아래에 뜨는, 이을 수 있는 파일.
    fn offer_list(&self, pen: &Pen, range: Range<usize>, theme: &Theme, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let input = pen.text.read(cx);
        let (at, chosen, query) = (input.below(range.start)?, input.choice(), input.text()[range].trim().to_string());
        let rows = pen.offers.iter().enumerate().map(|(i, offer)| {
            let (sign, name) = match offer.kind {
                Some(kind) => (sign_of(kind), offer.name.clone()),
                None => (PLUS, say!("New note “{name}”", name = query).into()),
            };
            let row = menu_item(("offer", i), theme)
                .h(px(32.))
                .rounded(px(8.))
                .when(i == chosen, |this| this.bg(theme.sunken))
                .child(icon(sign, 16., 1.8, theme.muted))
                .child(div().min_w_0().truncate().child(name))
                // 누르는 동안에도 글 쓰는 칸에 초점을 둔다.
                .on_mouse_down(MouseButton::Left, |_, window, cx| {
                    window.prevent_default();
                    cx.stop_propagation();
                })
                .on_click(cx.listener(move |this, _, window, cx| this.complete(i, window, cx)));
            div().when(offer.kind.is_none() && i > 0, |this| this.child(menu_rule(theme).mx(px(10.)))).child(row)
        });
        let list = menu("offers", theme).w(px(300.)).p(px(6.)).rounded(px(12.)).shadow(lifted()).children(rows);
        Some(deferred(anchored().position(at).snap_to_window_with_margin(px(8.)).child(div().pt(px(4.)).child(list))).with_priority(1))
    }

    /// 여기로 이어진 파일과 그 링크가 있는 줄.
    fn backlinks(&self, leaf: &Leaf, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let hover = theme.tint(0.035, theme.panel);
        let rows = leaf.back.iter().enumerate().map(|(i, back)| {
            let path = back.path.clone();
            // 줄을 누르면 그 파일을 열므로, 줄 안의 링크는 색으로만 보인다.
            let line = rich(format!("back/{i}").into(), &back.line, theme).links(vec![]).line(0);
            div()
                .id(("back", i))
                .flex()
                .items_start()
                .gap(px(11.))
                .mx(px(-10.))
                .px(px(10.))
                .py(px(8.))
                .rounded(px(9.))
                .cursor_pointer()
                .hover(move |style| style.bg(hover))
                .child(icon(sign_of(back.kind), 16., 1.8, theme.muted).mt(px(3.)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .line_height(px(21.))
                        .child(div().truncate().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).child(back.name.clone()))
                        .child(div().truncate().text_size(px(13.)).text_color(theme.muted).child(line)),
                )
                .on_click(cx.listener(move |this, _, window, cx| this.choose_note(path.clone(), window, cx)))
        });
        let count = leaf.back.len();
        let title = if count == 1 { say!("1 file links here").to_string() } else { say!("{n} files link here", n = count) };
        div()
            .flex()
            .flex_col()
            .gap(px(2.))
            .mt(px(36.))
            .pt(px(18.))
            .border_t_1()
            .border_color(theme.line)
            .child(div().flex().items_center().gap(px(7.)).pb(px(4.)).child(icon(LINK, 14., 1.8, theme.muted)).child(quiet(title, theme)))
            .children(rows)
    }

    /// 아직 아무것도 적지 않은 AGENTS.md.
    fn no_rules(&self, project: &Project, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let agent = self.agent().and_then(|name| self.works.agents.iter().find(|agent| agent.name == name));
        let id = project.id.clone();
        let ask = agent.map(|agent| {
            chip("ask-draft", theme).h(px(34.)).px(px(13.)).font_weight(FontWeight::MEDIUM).bg(theme.sunken).child(logo(&agent.logo, 16.)).child(say!("Ask for a draft")).on_click(cx.listener(move |this, _, window, cx| {
                this.compose_in(id.clone(), window, cx);
                this.suggest(crate::lib::words::say(DRAFT), window, cx);
            }))
        });
        let bare = self.context.binder.papers.as_ref().is_some_and(|papers| papers.files.len() < 3);
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .items_center()
            .px(px(36.))
            .pt(px(44.))
            .pb(px(24.))
            .child(
                div()
                    .w_full()
                    .max_w(px(PROSE))
                    .text_size(px(14.5))
                    .line_height(px(26.))
                    .child(div().text_color(theme.faint).child(say!("Write down what this project is and what every agent must keep to.")))
                    .child(div().flex().pt(px(16.)).children(ask)),
            )
            .child(div().flex_1())
            .when(bare, |this| this.child(quiet(say!("Drop files here for the agents to read"), theme).text_color(theme.faint)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &str, name: &str) -> Filed {
        Filed { path: path.to_string().into(), name: name.to_string().into(), kind: Kind::Doc, line: None }
    }

    #[test]
    fn offers_files_to_link_to() {
        let files = [file("AGENTS.md", "AGENTS.md"), file("memory/쿠폰 사용.md", "쿠폰 사용"), file("memory/표.md", "표"), file("브랜드/표.md", "표"), file("옛 쿠폰.pdf", "옛 쿠폰.pdf")];
        let names = |own: Option<&str>, query: &str| offers(&files, own.map(|own| own.to_string().into()).as_ref(), query).into_iter().map(|offer| (offer.name.to_string(), offer.kind.is_some())).collect::<Vec<_>>();
        let row = |name: &str, there: bool| (name.to_string(), there);
        // 앞이 맞는 것이 먼저이고, 그대로인 이름이 없으면 새 노트가 될 수 있다.
        assert_eq!(names(None, "쿠폰"), [row("쿠폰 사용", true), row("옛 쿠폰.pdf", true), row("쿠폰", false)]);
        assert_eq!(names(None, "agents.MD"), [row("AGENTS.md", true)]);
        // 이름이 같은 파일이 여럿이면 어느 것인지 적는다. 고치는 파일 자신은 빼고.
        assert_eq!(names(Some("memory/표.md"), "표"), [row("브랜드/표", true)]);
        assert_eq!(names(None, "").len(), 5);
    }

    #[test]
    fn finds_what_is_right_inside_a_folder() {
        assert_eq!([within("a.md", ""), within("a/b.md", ""), within("a/b.md", "a"), within("ab/c.md", "a"), within("a/b/c.md", "a")], [Some("a.md"), None, Some("b.md"), None, None]);
    }
}
