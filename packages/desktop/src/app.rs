//! 창 하나의 상태. 다리가 보낸 화면(Scene)과 창에만 있는 것(배율, 스크롤, 쓰던 답)을 쥔다.

use std::{collections::{HashMap, HashSet}, path::PathBuf};

use anyhow::Result;
use futures::StreamExt as _;
use gpui::{
    ClipboardItem, Context, Entity, FocusHandle, Focusable, FontWeight, Pixels, Point, ScrollHandle, SharedString, SystemNotification, Task, Window, div, prelude::*, px,
};
use serde::Serialize;

use crate::{
    CloseWindow, Dismiss, FindWork, FitGraph, Minimize, NewRequest, NextChange, OpenFolder, OpenSettings, PreviousChange, Refresh, ResetZoom, ShowChat, ShowResults, ShowMap, Speak, ZoomIn, ZoomOut,
    attach::{self, Attached},
    bridge::Bridge,
    code::SPLIT_FROM,
    compose::Composer,
    context::Binder,
    diff::Look,
    dock,
    graph::{Pan, Zoom},
    input::{Copy, Input, Submitted},
    keep::Kept,
    open::Unfolded,
    parts::{STOP, button, plain},
    pick,
    project::Editor,
    propose::{self, Proposing},
    scene::{Ask, AskKind, Changes, Command, Handed, Join, Map, Moved, News, Notice, Output, Replied, ReplyKind, Request, Scene, TaskNow, Tone, Work, Works},
    settings::SettingsPage,
    skills::Bench,
    tabs::Tab,
    task::{self, Sight},
    theme::{SANS, Theme, mix},
    titlebar,
    words::{self, Language},
    works::{self, Finding, Moving, Renaming},
};

/// 물음마다 쓰던 답. 상세를 열거나 화면이 갱신돼도 남는다.
pub struct Draft {
    pub input: Entity<Input>,
    pub error: Option<SharedString>,
    pub sending: bool,
}

pub struct Desk {
    pub focus: FocusHandle,
    pub scroll: ScrollHandle,
    pub zoom: Zoom,
    pub scale: f32,
    /// 지도의 오른쪽과 아래에서 떠 있는 것에 가린 폭과 높이
    pub covered: [f32; 2],
    /// 아래쪽 칸의 높이. 처음 그리기 전에는 0이다.
    pub dock_height: f32,
    pub pan: Option<Pan>,
    /// 화면에 보이게 옮겨 갈 작업
    pub reveal: Option<SharedString>,
    /// 높이를 잰 물음 카드
    pub measured: HashSet<SharedString>,
    pub drafts: HashMap<SharedString, Draft>,
    pub works: Works,
    pub composer: Composer,
    pub settings: SettingsPage,
    /// 스킬을 읽고 고치는 판. 열쇠는 프로젝트의 id이고, 설정 화면이면 비어 있다.
    pub benches: HashMap<SharedString, Bench>,
    /// 프로젝트 화면. 요청, 설정 화면은 이 위에 열린다.
    pub binder: Binder,
    /// 만들거나 고치는 프로젝트. 다른 화면 위에 뜬다.
    pub editor: Option<Editor>,
    pub menu: Option<Moving>,
    /// 목록에서 찾는 중이다.
    pub finding: Option<Finding>,
    pub renaming: Option<Renaming>,
    /// 지울지 묻고 있는 일
    pub erasing: Option<Work>,
    pub moved: Option<Moved>,
    pub chats: HashMap<SharedString, Entity<Input>>,
    /// 할 말마다 붙인 파일. 열쇠는 일의 key, 요청 창은 keep::REQUEST.
    pub attached: HashMap<SharedString, Attached>,
    /// 마지막으로 적어 둔, 껐다 켜도 남는 것
    pub kept: Kept,
    pub keeping: Option<Task<()>>,
    /// 다른 곳에서 아직 도는데도 가져오기로 한 일
    pub taking: Option<SharedString>,
    /// 고른 탭. 무엇을 보일지는 tab_of가 정한다.
    pub tab: Tab,
    pub chat_scroll: ScrollHandle,
    pub report_scroll: ScrollHandle,
    pub changes: Option<Changes>,
    pub look: Look,
    /// 목록을 한 번이라도 받았는가. 맡긴 일이 하나도 없으면 요청 화면부터 연다.
    pub listed: bool,
    /// 고른 태스크가 하고 있는 일
    pub task: Option<TaskNow>,
    /// 도는 태스크마다 지금 하는 일 한 줄. 카드에 보인다.
    pub doing: HashMap<SharedString, SharedString>,
    pub sight: Sight,
    /// 보고 있는 일이 컨텍스트에서 바꾼 파일
    pub handed: Vec<Handed>,
    scene: Option<Scene>,
    bridge: Option<Bridge>,
    failure: Option<SharedString>,
    pub note: Option<Replied>,
    /// 따로 고친 것을 넣는 중이다. 그동안 단추에 적을 말(word!).
    pub applying: Option<&'static str>,
    /// 위쪽 단추에서 펼친 목록
    pub unfolded: Option<Unfolded>,
    /// 끝난 일의 보고를 한 줄로 접어 두었다.
    pub brief: bool,
    pub opener: Option<SharedString>,
    pub proposing: Option<Proposing>,
    /// 창을 옮기려고 제목 줄을 누른 자리
    pub gripped: Option<Point<Pixels>>,
    /// 제목 줄을 한 번 누른 자리. 두 번 누르기는 두 번 다 제목 줄이어야 한다.
    pub tapped: Option<Point<Pixels>>,
    width: f32,
    _listen: Task<()>,
}

impl Focusable for Desk {
    fn focus_handle(&self, _: &gpui::App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Desk {
    pub fn new(project: Option<PathBuf>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let kept = Kept::read();
        attach::sweep(&kept.drafts.values().flat_map(|unsent| &unsent.files).collect::<Vec<_>>());
        let opener = kept.opener.clone();
        let attached = kept.drafts.iter().map(|(key, unsent)| (key.clone(), Attached::from(unsent.files.clone()))).collect();
        let mut this = Self {
            focus: cx.focus_handle(),
            scroll: ScrollHandle::new(),
            zoom: Zoom::Auto,
            scale: 1.,
            covered: [0.; 2],
            dock_height: 0.,
            pan: None,
            reveal: None,
            measured: HashSet::new(),
            drafts: HashMap::new(),
            works: Works::default(),
            composer: Composer::new(&kept, window, cx),
            settings: SettingsPage::default(),
            benches: HashMap::new(),
            binder: Binder::default(),
            editor: None,
            menu: None,
            finding: None,
            renaming: None,
            erasing: None,
            moved: None,
            chats: HashMap::new(),
            attached,
            kept,
            keeping: None,
            taking: None,
            tab: Tab::Map,
            chat_scroll: ScrollHandle::new(),
            report_scroll: ScrollHandle::new(),
            changes: None,
            look: Look::default(),
            listed: false,
            task: None,
            doing: HashMap::new(),
            sight: Sight::default(),
            handed: vec![],
            scene: None,
            bridge: None,
            failure: None,
            note: None,
            applying: None,
            unfolded: None,
            brief: false,
            opener,
            proposing: None,
            gripped: None,
            tapped: None,
            width: 0.,
            _listen: Task::ready(()),
        };
        if let Err(error) = this.connect(project, window, cx) {
            this.failure = Some(format!("{error:#}").into());
        }
        // 알림을 누르면 그 일을 연다.
        let (desk, handle) = (cx.weak_entity(), window.window_handle());
        cx.on_system_notification_response(move |response, cx| {
            cx.activate(true);
            let desk = desk.clone();
            handle
                .update(cx, |_, window, cx| {
                    window.activate_window();
                    desk.update(cx, |this, cx| this.open_work(&response.tag, window, cx)).ok();
                })
                .ok();
        });
        cx.observe_self(|this, cx| this.keep_soon(cx)).detach();
        cx.on_app_quit(|this, cx| {
            this.keep_now(cx);
            async {}
        })
        .detach();
        cx.on_release(|this, cx| this.keep_now(cx)).detach();
        cx.observe_window_appearance(window, |_, _, cx| cx.notify()).detach();
        this.focus.focus(window, cx);
        this
    }

    fn connect(&mut self, project: Option<PathBuf>, window: &mut Window, cx: &mut Context<Self>) -> Result<()> {
        let (bridge, mut output) = Bridge::start(project)?;
        self.bridge = Some(bridge);
        self._listen = cx.spawn_in(window, async move |this, cx| {
            while let Some(message) = output.next().await {
                let done = this.update_in(cx, |this, window, cx| match message {
                    Output::Scene(scene) => this.take(*scene, window, cx),
                    Output::Desk(works) => this.list(works, window, cx),
                    Output::News(news) => this.tell(news, window, cx),
                    Output::Replied(replied) => this.replied(replied, cx),
                    Output::Proposal(proposal) => this.proposed(proposal, window, cx),
                    Output::Started(started) => this.started(started, window, cx),
                    Output::Changes(changes) => this.changed(changes, cx),
                    Output::Task(task) => this.worked(task, cx),
                    Output::Doing(doing) => {
                        this.doing = doing;
                        cx.notify();
                    }
                    Output::Sheet(sheet) => this.put_sheet(sheet, cx),
                    Output::Page(page) => {
                        this.look.seen.put(page);
                        cx.notify();
                    }
                    Output::Handed(handed) => {
                        this.handed = handed;
                        cx.notify();
                    }
                    Output::Folder(papers) => this.papers(papers, cx),
                    Output::Note(leaf) => this.leaf(leaf, cx),
                    Output::Found(found) => this.found(found, cx),
                    Output::Jotted(jotted) => this.jotted(jotted, window, cx),
                    Output::Reading(reading) => this.opened(reading, window, cx),
                    Output::Gathering(gathering) => this.looked(gathering, cx),
                    Output::Shelved(shelved) => this.shelved(shelved, cx),
                    Output::Saved(id) => this.saved(id, window, cx),
                    Output::Moved(moved) => {
                        this.moved = Some(moved);
                        cx.notify();
                    }
                });
                if done.is_err() {
                    return;
                }
            }
            this.update(cx, |this, cx| {
                this.failure = Some(say!("The part of the app that reads mshr stopped. Reopen the window.").into());
                cx.notify();
            })
            .ok();
        });
        Ok(())
    }

    /// 요청, 설정, 프로젝트 화면이 아니라 고른 일을 보고 있는가.
    pub fn on_work(&self) -> bool {
        !self.composing() && !self.settings.open && self.editor.is_none() && !self.binder.open
    }

    pub fn show_work(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.editor = None;
        self.moved = None;
        self.leave_binder();
        self.leave_settings(window, cx);
        self.leave_composer(window, cx);
    }

    /// key: 목록의 한 줄 (Work의 key).
    pub fn open_work(&mut self, key: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        self.show_work(window, cx);
        self.send(Command::Open { key: key.clone() });
        cx.dismiss_system_notification(key).detach();
        cx.notify();
    }

    /// 사용자를 부를 일을 알린다. 지금 보고 있는 일은 화면이 말한다.
    fn tell(&mut self, news: News, window: &Window, cx: &mut Context<Self>) {
        let watched = (window.is_window_active() && self.on_work()).then(|| self.works.at.clone());
        for Notice { key, title, body } in news.show {
            if watched.as_ref() != Some(&key) {
                cx.show_system_notification(SystemNotification { tag: key, title, body, actions: vec![] });
            }
        }
        for key in news.gone {
            cx.dismiss_system_notification(&key).detach();
        }
    }

    /// 다른 말로 바꾼다. 다리가 정한 글은 다리가 새로 보낸다.
    pub fn speak(&mut self, language: Option<Language>, cx: &mut Context<Self>) {
        words::speak(language);
        self.set(None, "language", language);
        titlebar::set_menus(crate::menus(), cx);
        self.send(Command::Language { language: words::language() });
        self.measured.clear();
        self.forget_shelf_words();
        cx.notify();
    }

    /// 설정을 고른다. project가 없으면 모든 프로젝트의 기본값이다. value가 None이면 고른 것을 없앤다.
    pub fn set(&mut self, project: Option<SharedString>, name: &'static str, value: impl Serialize) {
        let value = serde_json::to_value(value).expect("a plain value");
        self.send(Command::Set { project, name, value });
    }

    pub fn send(&mut self, command: Command) {
        if let Some(bridge) = &mut self.bridge {
            bridge.send(&command);
        }
    }

    fn list(&mut self, works: Works, window: &mut Window, cx: &mut Context<Self>) {
        // 보던 일을 지웠고 남은 일이 없을 때도 요청 화면을 연다.
        let nothing = |works: &Works| works.at.trim_matches('\0').is_empty();
        if nothing(&works) && (!self.listed || !nothing(&self.works)) {
            self.compose(window, cx);
        }
        // 보던 프로젝트를 지웠다.
        let known = |works: &Works| self.binder.shows(works);
        if known(&self.works) && !known(&works) {
            self.leave_binder();
        }
        self.listed = true;
        self.works = works;
        cx.notify();
    }

    fn take(&mut self, scene: Scene, window: &mut Window, cx: &mut Context<Self>) {
        let writing = |this: &Self, window: &Window, cx: &Context<Self>| this.drafts.values().any(|draft| draft.input.focus_handle(cx).is_focused(window));
        let wrote = writing(self, window, cx);
        let before = self.scene.as_ref();
        if before.is_none_or(|before| before.plan != scene.plan) {
            self.scroll.set_offset(Point::default());
            self.zoom = Zoom::Auto;
            self.drafts.clear();
            self.measured.clear();
            self.note = None;
            self.unfolded = None;
            self.brief = false;
            self.report_scroll.set_offset(Point::default());
            self.unpick(cx);
            self.tab = Tab::Map;
            self.taking = None;
            // 답할 것이 있으면 그 카드부터 보인다.
            self.reveal = scene.map.as_ref().and_then(|map| map.asks.iter().find_map(|ask| ask.id.clone()));
        }
        self.look.work = scene.request.as_ref().map(|request| request.key.clone()).unwrap_or_default();
        if let Some(request) = &scene.request {
            self.open_chat(&request.key, window, cx);
        }
        if let Some(join) = &scene.join {
            self.open_chat(&join.key, window, cx);
        }
        // 새로 고른 카드가 오른쪽에 뜨는 판에 가리면 비켜서 보인다. 판이 뜨는 지금에야 얼마나 가리는지 안다.
        let picked = |scene: &Scene| Some(scene.map.as_ref()?.detail.as_ref()?.row.id.clone());
        if let Some(id) = picked(&scene).filter(|id| self.selected() != Some(id)) {
            self.reveal = Some(id);
        }
        window.set_window_title(&format!("{} · mshr", scene.title));
        let asks = scene.map.as_ref().map_or(&[][..], |map| &map.asks);
        for ask in asks {
            if self.drafts.contains_key(&ask.key) {
                continue;
            }
            self.drafts.insert(ask.key.clone(), self.draft(ask, window, cx));
        }
        self.drafts.retain(|key, _| asks.iter().any(|ask| ask.key == *key));
        // 쓰던 칸이 사라지면 창이 초점을 돌려받는다. 그러지 않으면 단축키가 듣지 않는다.
        if wrote && !writing(self, window, cx) {
            self.focus.focus(window, cx);
        }
        self.scene = Some(scene);
        cx.notify();
    }

    /// 이 열쇠의 일을 앱 밖에서 하다가 여기서 이어 하려는 참인가.
    pub fn joining(&self, key: &SharedString) -> Option<&Join> {
        self.scene.as_ref()?.join.as_ref().filter(|join| join.key == *key)
    }

    fn draft(&self, ask: &Ask, window: &mut Window, cx: &mut Context<Self>) -> Draft {
        let hint = match ask.kind {
            AskKind::Answer if ask.options.is_empty() => word!("Answer, or ask something back"),
            AskKind::Answer => word!("Or write your own answer"),
            AskKind::Approval => word!("Say what to change, if anything"),
        };
        let input = cx.new(|cx| Input::new(hint, cx));
        // 쓴 글에 따라 보내기 단추가 켜진다.
        cx.observe(&input, |_, _, cx| cx.notify()).detach();
        let (key, kind) = (ask.key.clone(), ask.kind);
        cx.subscribe_in(&input, window, move |this, _, _: &Submitted, window, cx| {
            if kind == AskKind::Answer {
                this.reply(&key, ReplyKind::Answer, window, cx);
            }
        })
        .detach();
        Draft { input, error: None, sending: false }
    }

    pub fn write(&mut self, key: &SharedString, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(draft) = self.drafts.get(key) {
            draft.input.update(cx, |input, cx| {
                input.rewrite(text, window, cx);
                input.focus_handle(cx).focus(window, cx);
            });
        }
    }

    pub fn reply(&mut self, key: &SharedString, kind: ReplyKind, window: &mut Window, cx: &mut Context<Self>) {
        let Some(draft) = self.drafts.get_mut(key) else { return };
        let text = draft.input.read(cx).text().to_string();
        let missing = text.trim().is_empty();
        if draft.sending || (missing && kind == ReplyKind::Answer) {
            return;
        }
        if missing && kind == ReplyKind::Reject {
            // 거절한 이유는 다시 할 작업에 그대로 전해진다.
            draft.error = Some(say!("Say what to change.").into());
            draft.input.focus_handle(cx).focus(window, cx);
            return cx.notify();
        }
        draft.sending = true;
        draft.error = None;
        self.send(Command::Reply { key: key.clone(), kind, text });
        cx.notify();
    }

    fn replied(&mut self, replied: Replied, cx: &mut Context<Self>) {
        if let Some(draft) = self.drafts.get_mut(&replied.key) {
            draft.sending = false;
            if !replied.ok && !replied.closed {
                draft.error = Some(replied.note.clone());
                return cx.notify();
            }
        }
        // 물음에 대한 답이 아니면 단추로 시킨 일이 끝난 것이다.
        if replied.key.is_empty() {
            self.applying = None;
        }
        if replied.key == propose::KEY && self.published(&replied) {
            return cx.notify();
        }
        // 띄울 말이 따로 있으면(clash_note) 여기는 비어 있다.
        if replied.note.is_empty() {
            return cx.notify();
        }
        let passing = replied.ok;
        self.note = Some(replied);
        cx.notify();
        // 잘 보냈다는 말은 잠깐만 보인다. 실패는 누를 때까지 남는다.
        if passing {
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(std::time::Duration::from_secs(4)).await;
                this.update(cx, |this, cx| {
                    this.note.take_if(|note| note.ok);
                    cx.notify();
                })
                .ok();
            })
            .detach();
        }
    }

    pub fn selected(&self) -> Option<&SharedString> {
        Some(&self.scene.as_ref()?.map.as_ref()?.detail.as_ref()?.row.id)
    }

    /// 그래프에서 누르면 고르고, 고른 것을 다시 누르면 닫는다.
    pub fn pick_task(&mut self, id: &SharedString, cx: &mut Context<Self>) {
        let id = (self.selected() != Some(id)).then(|| id.clone());
        self.send(Command::Select { id });
        cx.notify();
    }

    /// 다른 곳에서 누르면 고르고 그래프에서 보이게 한다.
    pub fn go_to(&mut self, id: &SharedString, cx: &mut Context<Self>) {
        self.tab = Tab::Map;
        self.reveal = Some(id.clone());
        self.send(Command::Select { id: Some(id.clone()) });
        cx.notify();
    }

    /// 오른쪽 판을 닫는다.
    pub fn close(&mut self, cx: &mut Context<Self>) {
        self.send(Command::Select { id: None });
        cx.notify();
    }

    /// 고른 글이나 코드를 복사한다.
    fn copy_picked(&self, cx: &mut Context<Self>) {
        let code = self.changes.as_ref().and_then(|changes| self.look.picked(changes));
        match code.or_else(|| pick::picked(cx)).or_else(|| self.on_page().copied()) {
            Some(text) => cx.write_to_clipboard(ClipboardItem::new_string(text)),
            None => cx.propagate(),
        }
    }

    /// 보던 화면을 떠나면 고른 것도 푼다.
    pub fn unpick(&mut self, cx: &mut Context<Self>) {
        self.look.unpick();
        pick::clear(cx);
    }

    /// 보고 있는 일이 속한 프로젝트.
    pub fn belongs_to(&self) -> Option<SharedString> {
        self.scene.as_ref()?.home.as_ref()?.id.clone()
    }

    pub fn request(&self) -> Option<&Request> {
        self.scene.as_ref()?.request.as_ref()
    }

    fn header(&self, scene: &Scene, width: f32, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let away = self.tab_of(scene) != Tab::Map;
        // 답할 카드가 화면 밖에 있으면 그리로 가는 길을 둔다.
        let on_card = |map: &Map, ask: &Ask| map.cells.iter().any(|cell| cell.ask.as_ref() == Some(&ask.key));
        let hidden = scene.map.as_ref().and_then(|map| map.asks.iter().find(|ask| away || self.out_of_sight(map, ask)).map(|ask| ask.id.clone().filter(|_| on_card(map, ask))));
        // 좁은 창에서는 얼마나 끝났는지가 먼저라, 나머지 수는 급한 것만 남긴다.
        let crowded = width < 900.;
        let stats = scene.map.iter().flat_map(|map| &map.stats).filter(|stat| stat.failed || !crowded).map(|stat| {
            div().flex().flex_none().gap(px(4.)).when(stat.failed, |this| this.text_color(theme.fail)).child(stat.value.clone()).child(stat.name.clone())
        });
        let working = scene.request.as_ref().is_some_and(|request| request.working);
        let bar = div()
            .flex()
            .flex_none()
            .items_center()
            .gap(px(10.))
            .h(px(works::TOP))
            .pl(px(24.))
            .pr(px(16.))
            .child(div().min_w(px(60.)).truncate().text_size(px(14.5)).font_weight(FontWeight::SEMIBOLD).child(scene.title.clone()))
            // 제목이 먼저다. 나머지는 남는 자리에만 보인다.
            .child(
                div()
                    .flex()
                    .flex_1()
                    .items_center()
                    .gap(px(10.))
                    .min_w_0()
                    .overflow_hidden()
                    .text_size(px(12.5))
                    .text_color(theme.faint)
                    .children(scene.home.as_ref().map(|home| self.belongs(home, theme, cx).block_mouse_except_scroll()))
                    .child(div().min_w_0().truncate().child(scene.caption.clone()))
                    .children(stats)
                    .children(scene.request.iter().flat_map(|request| &request.pulls).map(|pull| self.pull_link(pull, theme).block_mouse_except_scroll())),
            )
            .children(self.tabs(scene, theme, cx).map(|tabs| tabs.block_mouse_except_scroll()))
            .children(hidden.map(|id| {
                button("answer", theme)
                    .block_mouse_except_scroll()
                    .border_color(theme.tone(Tone::User))
                    .text_color(theme.tone_text(Tone::User))
                    .child(say!("Go to the question"))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.tab = Tab::Map;
                        this.reveal = id.clone();
                        cx.notify();
                    }))
            }))
            .children(self.open_button(theme, cx).map(|open| open.block_mouse_except_scroll()))
            .children(scene.request.as_ref().and_then(|request| self.apply_buttons(request, scene.home.as_ref().and_then(|home| home.id.as_ref()), theme, cx)).map(|apply| apply.block_mouse_except_scroll()))
            .when(working, |this| {
                this.child(plain("stop", STOP, theme).block_mouse_except_scroll().tooltip(|_, cx| Hint::view(say!("Stop the lead agent"), cx)).on_click(cx.listener(|this, _, _, _| this.send(Command::Stop))))
            });
        titlebar::grip(bar, cx)
    }

    /// 마지막 답의 결과. 아래쪽 칸 위에 잠깐 뜬다.
    pub fn notice(&self, theme: &Theme, cx: &mut Context<Self>) -> Option<impl IntoElement> {
        let note = self.note.as_ref()?;
        Some(
            div().absolute().top(px(8.)).left(px(0.)).right(px(0.)).flex().justify_center().child(
                div()
                    .id("note")
                    .occlude()
                    .px(px(12.))
                    .py(px(6.))
                    .rounded(px(8.))
                    .text_size(px(13.))
                    .map(|this| if note.ok { this.bg(theme.ink).text_color(theme.panel) } else { this.bg(mix(theme.fail, 0.12, theme.panel)) })
                    .cursor_pointer()
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.note = None;
                        cx.notify();
                    }))
                    .child(note.note.clone()),
            ),
        )
    }

    fn view(&mut self, scene: &Scene, width: f32, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> gpui::Div {
        let main = div().flex().flex_col().flex_1().min_w_0().h_full().child(self.header(scene, width, theme, cx)).children(self.moved.as_ref().map(|moved| self.moved_note(moved, theme, cx))).children(scene.request.as_ref().and_then(|request| self.clash_note(request, theme, cx))).children(scene.message.clone().filter(|_| scene.map.is_some()).map(|text| {
            div().flex_none().mx(px(20.)).mb(px(10.)).px(px(12.)).py(px(7.)).rounded(px(8.)).text_size(px(13.)).bg(mix(theme.fail, 0.1, theme.panel)).child(text)
        }));
        let page = div().relative().flex_1().min_h_0();
        let request = scene.request.as_ref();
        main.child(match (self.tab_of(scene), &scene.map) {
            (Tab::Results, _) if self.changes.is_some() => {
                self.look.wide = width >= SPLIT_FROM;
                // 그리는 동안 상태를 고쳐야 하므로 잠시 꺼내 둔다.
                let changes = self.changes.take();
                let bar = request.map(|request| self.bar(request, theme, cx));
                let results = changes.as_ref().map(|changes| self.results_page(changes, width, bar, theme, window, cx));
                self.changes = changes;
                page.children(results).children(self.notice(theme, cx))
            }
            (Tab::Map, Some(map)) => page.child(self.map(map, request, scene.join.as_ref(), width, theme, cx)),
            _ if request.is_none() && scene.map.is_none() => {
                page.child(div().size_full().flex().items_center().justify_center().p(px(40.)).text_color(theme.muted).child(scene.message.clone().unwrap_or_else(|| say!("No graph yet.").into())))
            }
            (_, map) => {
                let messages = map.as_ref().map_or(&[][..], |map| &map.messages);
                page.child(self.chat(request, messages, theme, cx)).children(self.dock(None, request, scene.join.as_ref(), theme, cx)).children(self.notice(theme, cx))
            }
        })
    }

    /// 지도 탭: 지도와 그 위에 떠 있는 것들.
    fn map(&mut self, map: &Map, request: Option<&Request>, join: Option<&Join>, width: f32, theme: &Theme, cx: &mut Context<Self>) -> gpui::Div {
        let panel = map.detail.as_ref().map(|detail| self.task_panel(detail, theme, cx).into_any_element());
        let covered = if panel.is_some() { task::WIDTH } else { 0. };
        let dock = self.dock(Some(map), request, join, theme, cx);
        let below = if dock.is_some() { self.dock_height + dock::GAP } else { 0. };
        // 배율 조절이 이 배율을 보이므로 지도를 먼저 만든다.
        let graph = self.graph(map, width, [covered, below], theme, cx);
        // 판은 지도를 밀지 않고 위에 뜬다. 보던 카드가 제자리에 남는다.
        let over = div().relative().flex_1().min_w_0().h_full().child(self.zoom_bar(below > 0. && width - covered < 1000., theme, cx)).children(dock).children(self.notice(theme, cx));
        div().size_full().child(graph).child(div().absolute().inset_0().flex().child(over).children(panel))
    }
}

/// 단추 위에 잠시 뜨는 설명.
pub struct Hint(SharedString);

impl Hint {
    pub fn view(text: impl Into<SharedString>, cx: &mut gpui::App) -> gpui::AnyView {
        cx.new(|_| Self(text.into())).into()
    }
}

impl Render for Hint {
    fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::of(window.appearance());
        div().px(px(8.)).py(px(4.)).rounded(px(6.)).bg(theme.ink).text_color(theme.panel).font_family(SANS).text_size(px(12.)).child(self.0.clone())
    }
}

impl Render for Desk {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::of(window.appearance());
        let width = f32::from(window.viewport_size().width) - works::WIDTH;
        if self.width != width {
            self.width = width;
            self.send(Command::Width { width });
        }
        let frame = div()
            .key_context("Desk")
            .track_focus(&self.focus)
            .on_action(cx.listener(|this, _: &Refresh, _, _| this.send(Command::Refresh)))
            .on_action(cx.listener(|this, _: &ZoomIn, _, cx| this.zoom_to(this.scale + 0.1, None, cx)))
            .on_action(cx.listener(|this, _: &ZoomOut, _, cx| this.zoom_to(this.scale - 0.1, None, cx)))
            .on_action(cx.listener(|this, _: &ResetZoom, _, cx| this.zoom_to(1., None, cx)))
            .on_action(cx.listener(|this, _: &FitGraph, _, cx| {
                this.zoom = Zoom::Fit;
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ShowMap, _, cx| this.show_tab(Tab::Map, cx)))
            .on_action(cx.listener(|this, _: &ShowResults, _, cx| this.show_tab(Tab::Results, cx)))
            .on_action(cx.listener(|this, _: &ShowChat, _, cx| this.show_tab(Tab::Chat, cx)))
            .on_action(cx.listener(|this, _: &NextChange, _, cx| this.step(1, cx)))
            .on_action(cx.listener(|this, _: &PreviousChange, _, cx| this.step(-1, cx)))
            .on_action(cx.listener(|this, Speak(language), _, cx| this.speak(*language, cx)))
            .on_action(cx.listener(|this, note: &pick::OpenNote, window, cx| this.open_note(note, window, cx)))
            .on_action(cx.listener(|this, _: &OpenSettings, window, cx| this.open_settings(window, cx)))
            .on_action(cx.listener(|this, _: &NewRequest, window, cx| this.compose(window, cx)))
            .on_action(cx.listener(|this, _: &OpenFolder, _, cx| this.open_folder(cx)))
            .on_action(cx.listener(|this, _: &FindWork, window, cx| this.find(window, cx)))
            .on_action(cx.listener(|this, _: &Dismiss, window, cx| {
                if this.menu.take().is_some() || this.erasing.take().is_some() || std::mem::take(&mut this.look.choosing) {
                    return cx.notify();
                }
                if this.unfolded.take().is_some() || this.leave_proposal(window, cx) {
                    return cx.notify();
                }
                if this.renaming.is_some() {
                    return this.leave_name(false, window, cx);
                }
                if this.finding.is_some() {
                    return this.leave_find(window, cx);
                }
                if this.editor.is_some() {
                    return this.leave_project(window, cx);
                }
                if this.settings.open {
                    return this.dismiss_settings(window, cx);
                }
                if this.composing() {
                    return this.leave_composer(window, cx);
                }
                if this.dismiss_binder(window, cx) || this.leave_note(window, cx) {
                    return;
                }
                this.focus.focus(window, cx);
                if this.tab == Tab::Map && this.selected().is_some() {
                    this.close(cx);
                }
            }))
            .on_action(cx.listener(|this, _: &Copy, _, cx| this.copy_picked(cx)))
            .on_action(|_: &CloseWindow, window, _| window.remove_window())
            .on_action(|_: &Minimize, window, _| window.minimize_window())
            .on_action(|_: &crate::Zoom, window, _| window.zoom_window())
            .size_full()
            .flex()
            .font_family(SANS)
            .text_size(px(14.))
            .line_height(px(20.))
            .relative()
            .bg(theme.bg)
            .text_color(theme.ink);
        let blank = |text: SharedString| div().flex_1().flex().items_center().justify_center().p(px(40.)).text_color(theme.muted).child(text);
        if let Some(failure) = self.failure.clone() {
            return frame.child(titlebar::bare(0., cx)).child(blank(failure));
        }
        // 그리는 동안 상태를 고쳐야 하므로 목록과 화면을 잠시 꺼내 둔다.
        let works = std::mem::take(&mut self.works);
        let scene = self.scene.take();
        let headed = self.editor.is_none() && self.settings.open || self.on_binder() || self.on_work() && scene.is_some();
        let frame = frame.when(!headed, |this| this.child(titlebar::bare(works::WIDTH, cx))).child(self.sidebar(&works, &theme, cx));
        self.works = works.clone();
        let page = || div().flex().flex_col().flex_1().min_w_0().h_full();
        let frame = if let Some(editor) = self.editor.take() {
            let frame = frame.child(page().child(self.project_page(&editor, &works, &theme, cx)));
            self.editor = Some(editor);
            frame
        } else if self.settings.open {
            frame.child(self.settings_page(&works, width, &theme, cx))
        } else if self.composing() {
            frame.child(page().child(self.composer(&works, &theme, cx)))
        } else if self.binder.open {
            frame.child(self.binder_page(&works, width, &theme, window, cx))
        } else {
            match &scene {
                Some(scene) => frame.child(self.view(scene, width, &theme, window, cx)),
                None => frame.child(blank(say!("Loading the map…").into())),
            }
        };
        self.scene = scene;
        frame.children(self.menu.as_ref().map(|menu| self.moving(menu, &works, &theme, cx))).children(self.erasing.as_ref().map(|work| self.erase_sheet(work, &theme, cx))).children(self.toss_sheet(&theme, cx)).children(self.toss_skill(&works, &theme, cx)).children(self.proposing.as_ref().map(|proposing| self.proposal_sheet(proposing, &theme, cx)))
    }
}
