//! 창 하나의 상태. 다리가 보낸 화면(Scene)과 창에만 있는 것(배율, 스크롤, 쓰던 답)을 쥔다.

use std::{collections::HashMap, path::PathBuf};

use anyhow::Result;
use futures::StreamExt as _;
use gpui::{
    Context, Entity, FocusHandle, Focusable, FontWeight, Point, ScrollHandle, SharedString, SystemNotification, Task, Window, div, prelude::*, px,
};

use crate::{
    CloseWindow, Dismiss, FitGraph, NewRequest, Refresh, ResetZoom, ZoomIn, ZoomOut,
    bridge::Bridge,
    compose::Composer,
    graph::{Pan, Zoom},
    input::{Input, Submitted},
    parts::{REFRESH, button, icon, status},
    scene::{Ask, AskKind, Command, Map, Output, Replied, ReplyKind, Scene, Works},
    side,
    theme::{SANS, Theme, mix},
    works,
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
    pub pan: Option<Pan>,
    pub reveal: Option<SharedString>,
    pub drafts: HashMap<SharedString, Draft>,
    pub works: Works,
    pub composer: Composer,
    pub chats: HashMap<SharedString, Entity<Input>>,
    /// 목록을 한 번이라도 받았는가. 맡긴 일이 하나도 없으면 요청 화면부터 연다.
    listed: bool,
    scene: Option<Scene>,
    bridge: Option<Bridge>,
    failure: Option<SharedString>,
    note: Option<Replied>,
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
        let mut this = Self {
            focus: cx.focus_handle(),
            scroll: ScrollHandle::new(),
            zoom: Zoom::Auto,
            scale: 1.,
            pan: None,
            reveal: None,
            drafts: HashMap::new(),
            works: Works::default(),
            composer: Composer::new(window, cx),
            chats: HashMap::new(),
            listed: false,
            scene: None,
            bridge: None,
            failure: None,
            note: None,
            width: 0.,
            _listen: Task::ready(()),
        };
        if let Err(error) = this.connect(project, window, cx) {
            this.failure = Some(format!("{error:#}").into());
        }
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
                    Output::Replied(replied) => this.replied(replied, cx),
                    Output::Started(started) => this.started(started, window, cx),
                });
                if done.is_err() {
                    return;
                }
            }
            this.update(cx, |this, cx| {
                this.failure = Some("The part of the app that reads mshr stopped. Reopen the window.".into());
                cx.notify();
            })
            .ok();
        });
        Ok(())
    }

    pub fn send(&mut self, command: Command) {
        if let Some(bridge) = &mut self.bridge {
            bridge.send(&command);
        }
    }

    fn list(&mut self, works: Works, window: &mut Window, cx: &mut Context<Self>) {
        if !self.listed && works.at.trim_matches('\0').is_empty() {
            self.compose(window, cx);
        }
        self.listed = true;
        self.works = works;
        cx.notify();
    }

    fn take(&mut self, scene: Scene, window: &mut Window, cx: &mut Context<Self>) {
        let before = self.scene.as_ref();
        if before.is_none_or(|before| before.plan != scene.plan) {
            self.scroll.set_offset(Point::default());
            self.zoom = Zoom::Auto;
            self.drafts.clear();
            self.note = None;
        }
        if let Some(request) = &scene.request {
            self.open_chat(&request.key, window, cx);
        }
        window.set_window_title(&format!("{} · mshr", scene.title));
        let asks = scene.map.as_ref().map_or(&[][..], |map| &map.asks);
        let away = !window.is_window_active();
        for ask in asks {
            if self.drafts.contains_key(&ask.key) {
                continue;
            }
            self.drafts.insert(ask.key.clone(), self.draft(ask, window, cx));
            // 창을 보고 있지 않을 때 새 물음이 오면 알린다.
            if away {
                cx.show_system_notification(SystemNotification {
                    tag: ask.key.clone(),
                    title: format!("{} · {}", scene.title, ask.who.name).into(),
                    body: ask.line.clone(),
                    actions: vec![],
                });
            }
        }
        self.drafts.retain(|key, _| {
            let open = asks.iter().any(|ask| ask.key == *key);
            if !open {
                cx.dismiss_system_notification(key).detach();
            }
            open
        });
        self.scene = Some(scene);
        cx.notify();
    }

    fn draft(&self, ask: &Ask, window: &mut Window, cx: &mut Context<Self>) -> Draft {
        let hint = match ask.kind {
            AskKind::Answer => "Answer, or ask something back",
            AskKind::Approval => "Say why, if there is something to add",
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
                input.set_text(text, window, cx);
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
            draft.error = Some("Say what to change.".into());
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

    fn selected(&self) -> Option<&SharedString> {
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
        self.reveal = Some(id.clone());
        self.send(Command::Select { id: Some(id.clone()) });
        cx.notify();
    }

    pub fn close(&mut self, cx: &mut Context<Self>) {
        self.send(Command::Select { id: None });
        cx.notify();
    }

    fn header(&self, scene: &Scene, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let mut top = div()
            .flex()
            .items_center()
            .gap(px(8.))
            .h(px(52.))
            .px(px(20.))
            .child(div().min_w_0().truncate().text_size(px(16.)).font_weight(FontWeight::BOLD).child(scene.title.clone()));
        if scene.live {
            let ok = theme.tone(crate::scene::Tone::Done);
            top = top.child(div().flex().flex_none().items_center().gap(px(5.)).text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(ok).child(div().size(px(6.)).rounded_full().bg(ok)).child("live"));
        }
        top = top.child(div().flex_1().min_w_0().truncate().pl(px(8.)).text_size(px(12.)).text_color(theme.faint).child(scene.caption.clone()));
        if let Some(map) = &scene.map {
            top = top.children(map.stats.iter().map(|stat| {
                div()
                    .flex()
                    .flex_none()
                    .gap(px(4.))
                    .pr(px(8.))
                    .text_size(px(12.8))
                    .text_color(theme.muted)
                    .child(div().font_weight(FontWeight::SEMIBOLD).text_color(if stat.failed { theme.fail } else { theme.ink }).child(stat.value.clone()))
                    .child(stat.name.clone())
            }));
        }
        top.child(button("refresh", theme).px(px(0.)).child(icon(REFRESH, 15., 2., theme.muted)).on_click(cx.listener(|this, _, _, _| this.send(Command::Refresh))))
    }

    fn progress(&self, map: &Map, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let hover = theme.sunken;
        div()
            .flex()
            .items_center()
            .gap(px(14.))
            .px(px(20.))
            .pb(px(12.))
            .text_size(px(13.))
            .child(div().flex_none().font_weight(FontWeight::SEMIBOLD).child(map.progress.clone()))
            .child(div().flex().flex_1().min_w(px(120.)).gap(px(3.)).h(px(7.)).children(map.bars.iter().map(|bar| {
                let mut part = div().h_full().min_w(px(2.)).rounded(px(2.)).bg(theme.tone(bar.tone));
                part.style().flex_grow = Some(bar.weight);
                part.style().flex_basis = Some(px(0.).into());
                part
            })))
            .child(div().flex().flex_none().gap(px(2.)).children(map.keys.iter().map(|key| {
                let phase = (!key.on).then_some(key.tone);
                div()
                    .id(SharedString::from(format!("key/{:?}", key.tone)))
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .px(px(7.))
                    .py(px(2.))
                    .rounded(px(6.))
                    .text_size(px(12.))
                    .text_color(theme.muted)
                    .cursor_pointer()
                    .map(|this| if key.on { this.bg(theme.ink).text_color(theme.panel) } else { this.hover(move |style| style.bg(hover)) })
                    .on_click(cx.listener(move |this, _, _, _| this.send(Command::Phase { phase })))
                    .child(div().size(px(8.)).rounded(px(2.)).bg(theme.tone(key.tone)))
                    .child(key.label.clone())
            })))
    }

    /// 손을 써야 하는 작업과 마지막 답의 결과.
    fn notices(&self, map: &Map, theme: &Theme, cx: &mut Context<Self>) -> Option<impl IntoElement> {
        if map.todo.is_empty() && self.note.is_none() {
            return None;
        }
        let todo = map.todo.iter().take(3).map(|todo| {
            let tone = theme.tone(todo.row.tone);
            let id = todo.row.id.clone();
            div()
                .id(SharedString::from(format!("todo/{id}")))
                .flex()
                .items_center()
                .gap(px(7.))
                .px(px(12.))
                .py(px(5.))
                .rounded(px(7.))
                .text_size(px(12.8))
                .bg(mix(tone, 0.09, theme.panel))
                .cursor_pointer()
                .hover(move |style| style.bg(gpui::Hsla::from(tone).opacity(0.18)))
                .on_click(cx.listener(move |this, _, _, cx| this.go_to(&id, cx)))
                .child(div().flex().items_center().justify_center().size(px(16.)).rounded_full().bg(tone).child(status(&todo.row, 12., theme.panel)))
                .child(div().font_weight(FontWeight::SEMIBOLD).child(todo.row.title.clone()))
                .child(div().text_color(theme.tone_text(todo.row.tone)).child(todo.why.clone()))
        });
        let more = map.todo.len().saturating_sub(3);
        let note = self.note.as_ref().map(|note| {
            div()
                .id("note")
                .px(px(10.))
                .py(px(5.))
                .rounded(px(6.))
                .text_size(px(12.8))
                .bg(if note.ok { theme.sunken } else { mix(theme.fail, 0.1, theme.panel) })
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.note = None;
                    cx.notify();
                }))
                .child(note.note.clone())
        });
        Some(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(px(8.))
                .px(px(20.))
                .pb(px(12.))
                .children(todo)
                .when(more > 0, |this| this.child(div().text_size(px(12.8)).text_color(theme.muted).child(format!("+{more} more"))))
                .children(note),
        )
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
            .on_action(cx.listener(|this, _: &NewRequest, window, cx| this.compose(window, cx)))
            .on_action(cx.listener(|this, _: &Dismiss, window, cx| {
                if this.composing() {
                    return this.leave_composer(window, cx);
                }
                this.focus.focus(window, cx);
                this.close(cx);
            }))
            .on_action(|_: &CloseWindow, window, _| window.remove_window())
            .size_full()
            .flex()
            .font_family(SANS)
            .text_size(px(14.))
            .line_height(px(20.))
            .bg(theme.bg)
            .text_color(theme.ink);
        let blank = |text: SharedString| div().flex_1().flex().items_center().justify_center().p(px(40.)).text_color(theme.muted).child(text);
        if let Some(failure) = self.failure.clone() {
            return frame.child(blank(failure));
        }
        // 그리는 동안 상태를 고쳐야 하므로 목록과 화면을 잠시 꺼내 둔다.
        let works = std::mem::take(&mut self.works);
        let scene = self.scene.take();
        let frame = frame.child(self.sidebar(&works, &theme, cx));
        self.works = works;
        let main = div().flex().flex_col().flex_1().min_w_0().h_full();
        if self.composing() {
            let works = self.works.clone();
            let main = main.child(div().flex_none().h(px(52.))).child(self.composer(&works, &theme, cx));
            self.scene = scene;
            return frame.child(main);
        }
        let Some(scene) = scene else { return frame.child(main.child(blank("Loading the map…".into()))) };
        let mut main = main.child(self.header(&scene, &theme, cx));
        main = match &scene.map {
            None => match &scene.request {
                Some(request) => main.child(self.request_page(request, &theme, cx)),
                None => main.child(blank(scene.message.clone().unwrap_or_else(|| "No graph yet.".into()))),
            },
            Some(map) => {
                let side = map.side || map.detail.is_some() || scene.request.is_some();
                let room = width - if side { side::WIDTH } else { 0. };
                main
                    .children(scene.message.clone().map(|text| div().mx(px(20.)).mb(px(10.)).px(px(10.)).py(px(6.)).rounded(px(6.)).text_size(px(13.)).bg(mix(theme.fail, 0.1, theme.panel)).child(text)))
                    .child(self.progress(map, &theme, cx))
                    .children(self.notices(map, &theme, cx))
                    .child(
                        div()
                            .flex()
                            .flex_1()
                            .min_h_0()
                            .border_t_1()
                            .border_color(theme.line)
                            .child(div().relative().flex_1().min_w_0().h_full().child(self.graph(map, room, &theme, cx)).child(self.zoom_bar(&theme, cx)))
                            .when(side, |this| this.child(self.side(map, scene.request.as_ref(), &theme, cx))),
                    )
            }
        };
        self.scene = Some(scene);
        frame.child(main)
    }
}
