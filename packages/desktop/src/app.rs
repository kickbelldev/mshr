//! 창 하나. 백본이 보낸 것을 맡은 기능에 나눠 주고, 지금 뜬 화면을 그린다. 상태는 기능마다 자기 것을 갖는다 (features/의 State).

use std::{path::PathBuf, rc::Rc, time::Duration};

use anyhow::Result;
use futures::{StreamExt as _, channel::mpsc::UnboundedReceiver};
use gpui::{ClipboardItem, Context, FocusHandle, Focusable, SharedString, Task, Window, div, prelude::*, px};

use crate::{
    CloseWindow, Dismiss, FindWork, FitGraph, Minimize, NewRequest, NextChange, OpenFolder, OpenSettings, PreviousChange, Refresh, ResetZoom, ShowChat, ShowMap, ShowResults, Speak, ZoomIn, ZoomOut,
    bridge::{Bridge, Sent},
    features::{
        board,
        context,
        handover,
        map,
        projects,
        results,
        schedules,
        services,
        settings,
        skills,
        talk::{self, wire::Request},
        task,
    },
    keep::{Keeper, Kept},
    lib::{
        input::Copy,
        pick,
        theme::{SANS, Theme, mix},
    },
    screen::{Screen, Screens},
    titlebar::{self, Grip},
    wire::{Command, Output, Replied, Scene, Works},
    work::Tab,
};

pub struct Desk {
    pub focus: FocusHandle,
    /// 백본이 마지막으로 보낸 목록. 그리면서 다른 상태를 고칠 수 있게 나눠 쥔다.
    pub works: Rc<Works>,
    /// 보고 있는 일
    scene: Option<Rc<Scene>>,
    pub screens: Screens,
    /// 고른 탭. 무엇을 보일지는 tab_of가 정한다.
    pub tab: Tab,
    pub board: board::State,
    pub map: map::State,
    pub task: task::State,
    pub talk: talk::State,
    pub results: results::State,
    pub schedules: schedules::State,
    pub services: services::State,
    pub handover: handover::State,
    pub projects: projects::State,
    pub context: context::State,
    pub skills: skills::State,
    pub settings: settings::State,
    pub keeper: Keeper,
    pub grip: Grip,
    /// 시킨 일이 어떻게 되었는지. 화면 위에 잠깐 뜬다.
    note: Option<Replied>,
    bridge: Option<Bridge>,
    failure: Option<SharedString>,
    width: f32,
    _listen: Task<()>,
}

impl Focusable for Desk {
    fn focus_handle(&self, _: &gpui::App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Desk {
    /// notices: 누른 알림 (notify::pressed).
    pub fn new(project: Option<PathBuf>, mut notices: UnboundedReceiver<Option<SharedString>>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let kept = Kept::read();
        let mut this = Self {
            focus: cx.focus_handle(),
            works: Rc::default(),
            scene: None,
            screens: Screens::default(),
            tab: Tab::Map,
            board: board::State::default(),
            map: map::State::default(),
            task: task::State::default(),
            talk: talk::State::new(&kept, window, cx),
            results: results::State::default(),
            schedules: schedules::State::default(),
            services: services::State::default(),
            handover: handover::State::new(kept.opener.clone()),
            projects: projects::State::default(),
            context: context::State::default(),
            skills: skills::State::default(),
            settings: settings::State::default(),
            keeper: Keeper::new(kept),
            grip: Grip::default(),
            note: None,
            bridge: None,
            failure: None,
            width: 0.,
            _listen: Task::ready(()),
        };
        if let Err(error) = this.connect(project, window, cx) {
            this.failure = Some(format!("{error:#}").into());
        }
        // 알림을 누르면 그 일을 연다.
        cx.spawn_in(window, async move |this, cx| {
            while let Some(key) = notices.next().await {
                let opened = this.update_in(cx, |this, window, cx| {
                    cx.activate(true);
                    window.activate_window();
                    if let Some(key) = key {
                        this.open_notice(&key, window, cx);
                    }
                });
                if opened.is_err() {
                    return;
                }
            }
        })
        .detach();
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
            let mut why = None;
            while let Some(message) = output.next().await {
                let message = match message {
                    Ok(Output::Replaced(_)) => {
                        why = Some(say!("Another version of mshr took over in the background. Quit this one and open it again to go on here.").into());
                        break;
                    }
                    Ok(message) => message,
                    Err(error) => {
                        why = Some(format!("{error:#}").into());
                        break;
                    }
                };
                let done = this.update_in(cx, |this, window, cx| match message {
                    Output::Replaced(_) => {}
                    Output::Scene(scene) => this.take(*scene, window, cx),
                    Output::Desk(works) => this.list(works, window, cx),
                    Output::News(news) => this.tell(news, window, cx),
                    Output::Replied(replied) => this.replied(replied, cx),
                    Output::Proposal(proposal) => this.proposed(proposal, window, cx),
                    Output::Started(started) => this.started(started, window, cx),
                    Output::Weighed(weighed) => this.weighed(weighed, cx),
                    Output::Changes(changes) => this.changed(changes, cx),
                    Output::Task(task) => this.worked(task, cx),
                    Output::Doing(doing) => this.doing_now(doing, cx),
                    Output::Sheet(sheet) => this.put_sheet(sheet, cx),
                    Output::Page(page) => this.put_page(page, cx),
                    Output::Turn(path) => this.code_of(None, Some(&path), cx),
                    Output::Handed(handed) => this.handed(handed, cx),
                    Output::Folder(papers) => this.papers(papers, cx),
                    Output::Note(leaf) => this.leaf(leaf, cx),
                    Output::Found(found) => this.found(found, cx),
                    Output::Jotted(jotted) => this.jotted(jotted, window, cx),
                    Output::Reading(reading) => this.opened(reading, window, cx),
                    Output::Gathering(gathering) => this.looked(gathering, cx),
                    Output::Shelved(shelved) => this.shelved(shelved, cx),
                    Output::Saved(id) => this.saved(id, window, cx),
                    Output::Timing(timing) => this.timing(timing, cx),
                    Output::Booked(booked) => this.booked(booked, window, cx),
                    Output::Services(groups) => this.found_services(groups, cx),
                    Output::Moved(moved) => this.moved(Some(moved), cx),
                });
                if done.is_err() {
                    return;
                }
            }
            this.update(cx, |this, cx| {
                this.failure = Some(why.unwrap_or_else(|| say!("The part of the app that reads mshr stopped. Reopen the window.").into()));
                cx.notify();
            })
            .ok();
        });
        Ok(())
    }

    /// 다른 화면에 가리지 않은, 고른 일을 보고 있는가.
    pub fn on_work(&self) -> bool {
        self.screens.now() == Screen::Work
    }

    pub fn show_work(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.close_editor();
        self.moved(None, cx);
        self.leave_binder();
        self.leave_schedule();
        self.leave_settings(window, cx);
        self.leave_composer(window, cx);
    }

    pub fn send(&mut self, command: impl Sent) {
        if let Some(bridge) = &mut self.bridge {
            bridge.send(&command);
        }
    }

    fn take(&mut self, scene: Scene, window: &mut Window, cx: &mut Context<Self>) {
        let wrote = self.answering(window, cx);
        if self.scene.as_ref().is_none_or(|before| before.plan != scene.plan) {
            self.note = None;
            self.tab = Tab::Map;
            self.map.restart(&scene);
            self.talk.restart();
            self.handover.fold();
            self.unpick(cx);
        }
        self.results.open(scene.request.as_ref().map(|request| request.key.clone()).unwrap_or_default());
        for key in scene.request.iter().map(|request| &request.key).chain(scene.join.iter().map(|join| &join.key)) {
            self.open_chat(key, window, cx);
        }
        // 새로 고른 카드가 오른쪽에 뜨는 판에 가리면 비켜서 보인다. 판이 뜨는 지금에야 얼마나 가리는지 안다.
        let picked = scene.map.as_ref().and_then(|map| Some(&map.detail.as_ref()?.row.id));
        if picked.is_some() && picked != self.selected() {
            self.map.reveal(picked.cloned());
        }
        window.set_window_title(&format!("{} · mshr", scene.title));
        let asks: Vec<_> = scene.map.iter().flat_map(|map| &map.asks).chain(scene.request.iter().flat_map(|request| &request.asks)).cloned().collect();
        self.sync_drafts(&asks, window, cx);
        // 쓰던 칸이 사라지면 창이 초점을 돌려받는다. 그러지 않으면 단축키가 듣지 않는다.
        if wrote && !self.answering(window, cx) {
            self.focus.focus(window, cx);
        }
        self.scene = Some(scene.into());
        cx.notify();
    }

    fn replied(&mut self, replied: Replied, cx: &mut Context<Self>) {
        cx.notify();
        // 띄울 말이 따로 있으면(clash_note) 여기는 비어 있다.
        if self.answered(&replied) || self.handed_over(&replied) || replied.note.is_empty() {
            return;
        }
        let passing = replied.ok;
        if !passing {
            self.task.failed();
        }
        self.note = Some(replied);
        // 잘 보냈다는 말은 잠깐만 보인다. 실패는 누를 때까지 남는다.
        if passing {
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(Duration::from_secs(4)).await;
                this.update(cx, |this, cx| {
                    this.note.take_if(|note| note.ok);
                    cx.notify();
                })
                .ok();
            })
            .detach();
        }
    }

    /// 백본에 닿기 전에 앱에서 실패한 일을 알린다.
    pub fn failed(&mut self, error: anyhow::Error, cx: &mut Context<Self>) {
        self.replied(Replied { key: "".into(), ok: false, closed: false, note: format!("{error:#}").into() }, cx);
    }

    pub fn scene(&self) -> Option<&Scene> {
        self.scene.as_deref()
    }

    pub fn request(&self) -> Option<&Request> {
        self.scene()?.request.as_ref()
    }

    /// 보고 있는 일이 든 프로젝트
    pub fn belongs_to(&self) -> Option<SharedString> {
        self.scene()?.home.as_ref()?.id.clone()
    }

    /// 고른 글이나 코드를 복사한다.
    fn copy_picked(&self, cx: &mut Context<Self>) {
        match self.results.picked().or_else(|| pick::picked(cx)).or_else(|| self.on_page().copied()) {
            Some(text) => cx.write_to_clipboard(ClipboardItem::new_string(text)),
            None => cx.propagate(),
        }
    }

    /// 보던 화면을 떠나면 고른 것도 푼다.
    pub fn unpick(&mut self, cx: &mut Context<Self>) {
        self.results.unpick();
        pick::clear(cx);
    }

    /// Esc: 위에 뜬 것부터 하나씩 닫는다.
    fn dismiss(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.leave_maker(window, cx) || self.keep_results(cx) {
            return;
        }
        if self.dismiss_board() || self.results.fold() || self.dismiss_handover(window, cx) {
            return cx.notify();
        }
        if self.dismiss_writing(window, cx) {
            return;
        }
        match self.screens.now() {
            Screen::Editor => return self.leave_project(window, cx),
            Screen::Settings => return self.dismiss_settings(window, cx),
            Screen::Compose => return self.leave_composer(window, cx),
            Screen::Project => {
                self.dismiss_binder(window, cx);
                return;
            }
            Screen::Schedule => return self.dismiss_schedule(cx),
            Screen::Work => {}
        }
        if self.leave_note(window, cx) {
            return;
        }
        self.focus.focus(window, cx);
        if self.tab == Tab::Map && self.selected().is_some() {
            self.close(cx);
        }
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
}

impl Render for Desk {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = Theme::of(window.appearance());
        let width = f32::from(window.viewport_size().width) - board::WIDTH;
        if self.width != width {
            self.width = width;
            self.send(map::wire::Command::Width { width });
        }
        let frame = div()
            .key_context("Desk")
            .track_focus(&self.focus)
            .on_action(cx.listener(|this, _: &Refresh, _, _| this.send(Command::Refresh)))
            .on_action(cx.listener(|this, _: &ZoomIn, _, cx| this.zoom_by(0.1, cx)))
            .on_action(cx.listener(|this, _: &ZoomOut, _, cx| this.zoom_by(-0.1, cx)))
            .on_action(cx.listener(|this, _: &ResetZoom, _, cx| this.zoom_to(1., None, cx)))
            .on_action(cx.listener(|this, _: &FitGraph, _, cx| this.zoom_to_fit(cx)))
            .on_action(cx.listener(|this, _: &ShowMap, _, cx| this.show_tab(Tab::Map, cx)))
            .on_action(cx.listener(|this, _: &ShowResults, _, cx| this.show_tab(Tab::Results, cx)))
            .on_action(cx.listener(|this, _: &ShowChat, _, cx| this.show_tab(Tab::Chat, cx)))
            .on_action(cx.listener(|this, _: &NextChange, _, cx| this.step(1, cx)))
            .on_action(cx.listener(|this, _: &PreviousChange, _, cx| this.step(-1, cx)))
            .on_action(cx.listener(|this, Speak(language), _, cx| this.speak(*language, cx)))
            .on_action(cx.listener(|this, note: &pick::OpenNote, window, cx| this.open_note(note, window, cx)))
            .on_action(cx.listener(|this, pick::FollowFile(file), _, cx| {
                // 앞서 누른 링크가 안 열린 까닭을 남겨 두지 않는다.
                this.note = None;
                this.send(results::wire::Command::Follow { file: file.clone() });
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &OpenSettings, window, cx| this.open_settings(window, cx)))
            .on_action(cx.listener(|this, _: &NewRequest, window, cx| this.compose(window, cx)))
            .on_action(cx.listener(|this, _: &OpenFolder, _, cx| this.open_folder(cx)))
            .on_action(cx.listener(|this, _: &FindWork, window, cx| this.find(window, cx)))
            .on_action(cx.listener(|this, _: &Dismiss, window, cx| this.dismiss(window, cx)))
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
        let (works, scene) = (self.works.clone(), self.scene.clone());
        let screen = self.screens.now();
        let page = || div().flex().flex_col().flex_1().min_w_0().h_full();
        let page = match screen {
            Screen::Editor => page().children(self.project_page(&works, &theme, cx)).into_any_element(),
            Screen::Settings => self.settings_page(&works, width, &theme, cx),
            Screen::Compose => page().child(self.composer(&works, &theme, cx)).into_any_element(),
            Screen::Project => self.binder_page(&works, width, &theme, window, cx),
            Screen::Schedule => page().children(self.schedule_page(&works, &theme, cx)).into_any_element(),
            Screen::Work => match &scene {
                Some(scene) => self.work_page(scene, width, &theme, window, cx).into_any_element(),
                None => blank(say!("Loading the map…").into()).into_any_element(),
            },
        };
        // 머리말이 있는 화면은 그 줄로 창을 옮긴다.
        let headed = matches!(screen, Screen::Settings | Screen::Project | Screen::Schedule) || screen == Screen::Work && scene.is_some();
        frame
            .when(!headed, |this| this.child(titlebar::bare(board::WIDTH, cx)))
            .child(self.sidebar(&works, &theme, cx))
            .child(page)
            .children(self.board_over(&theme, cx))
            .children(self.maker_sheet(&theme, cx))
            .children(self.toss_sheet(&theme, cx))
            .children(self.toss_skill(&works, &theme, cx))
            .children(self.unbook_sheet(&works, &theme, cx))
            .children(self.rerun_sheet(&theme, cx))
            .children(self.handover_over(&theme, cx))
    }
}
