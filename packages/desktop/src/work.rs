//! 고른 일의 화면: 머리말과 탭, 그 아래에 탭마다의 기능. 지도, 결과(만든 글과 표와 그림, 바뀐 코드), 리드와 나눈 말은 같은 일을 보는 세 가지 방법이다.

use gpui::{Context, Div, FontWeight, SharedString, Window, div, prelude::*, px};

use crate::{
    app::Desk,
    features::{
        map::wire::{Ask, Map},
        talk::{self, wire::{Join, Request}},
        task,
    },
    lib::{
        parts::{BOX, GRAPH, STOP, TALK, TOP, Hint, button, icon, plain},
        theme::{Theme, mix},
        wire::Tone,
    },
    titlebar,
    wire::Scene,
};

macro_rules! key {
    ($key:literal) => {
        if cfg!(target_os = "macos") { concat!("⌘", $key) } else { concat!("Ctrl ", $key) }
    };
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Tab {
    #[default]
    Map,
    Results,
    Chat,
}

impl Desk {
    /// 보일 탭. 계획이 생기기 전에는 지도 대신 대화를 보인다.
    pub fn tab_of(&self, scene: &Scene) -> Tab {
        match self.tab {
            Tab::Map if scene.map.is_none() => Tab::Chat,
            tab => tab,
        }
    }

    pub fn show_tab(&mut self, tab: Tab, cx: &mut Context<Self>) {
        if tab == Tab::Results && self.results.changes().is_none() {
            return;
        }
        if tab == Tab::Chat && self.tab != tab {
            self.chat_to_end();
        }
        if self.tab != tab {
            self.unpick(cx);
        }
        self.tab = tab;
        cx.notify();
    }

    /// 앱 밖에서 시작했고 오간 말도 없으면 지도뿐이라 탭이 없다.
    fn tabs(&self, scene: &Scene, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let request = scene.request.is_some();
        if !request && scene.map.as_ref().is_none_or(|map| map.messages.is_empty()) {
            return None;
        }
        let files = self.results.changes().map(|changes| changes.files.iter().filter(|file| !file.step).count());
        let made = files.map(|files| format!("{files}").into());
        let on = self.tab_of(scene);
        let tab = |tab: Tab, path: &str, name: &'static str, count: Option<SharedString>, ready: bool, hint: &'static str| {
            let color = if !ready { theme.faint } else if on == tab { theme.ink } else { theme.muted };
            div()
                .id(name)
                .flex()
                .items_center()
                .gap(px(6.))
                .h(px(26.))
                .px(px(11.))
                .rounded(px(7.))
                .text_size(px(13.))
                .text_color(color)
                .when(!ready, |this| this.opacity(0.6))
                .when(on == tab, |this| this.bg(theme.raised).shadow_xs().font_weight(FontWeight::MEDIUM))
                .child(icon(path, 14., 2., color))
                .child(name)
                .children(count.map(|count| div().text_color(theme.faint).font_weight(FontWeight::NORMAL).child(count)))
                .tooltip(move |_, cx| Hint::view(hint, cx))
                .when(ready, |this| this.cursor_pointer().on_click(cx.listener(move |this, _, _, cx| this.show_tab(tab, cx))))
        };
        let map = tab(Tab::Map, GRAPH, say!("Map"), None, scene.map.is_some(), if scene.map.is_some() { key!("1") } else { say!("No plan yet") });
        let results = request.then(|| tab(Tab::Results, BOX, say!("Results"), made, files.is_some(), if files.is_some() { key!("2") } else { say!("Nothing made yet") }));
        let chat = tab(Tab::Chat, TALK, say!("Chat"), None, true, key!("3"));
        Some(div().flex().flex_none().gap(px(2.)).p(px(3.)).rounded(px(10.)).bg(theme.tint(0.055, theme.bg)).child(map).children(results).child(chat))
    }

    fn header(&self, scene: &Scene, width: f32, theme: &Theme, cx: &mut Context<Self>) -> Div {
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
            .h(px(TOP))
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
                        this.map.reveal(id.clone());
                        cx.notify();
                    }))
            }))
            .children(self.open_button(theme, cx).map(|open| open.block_mouse_except_scroll()))
            .children(scene.request.as_ref().and_then(|request| self.apply_buttons(request, theme, cx)).map(|apply| apply.block_mouse_except_scroll()))
            .when(working, |this| {
                this.child(plain("stop", STOP, theme).block_mouse_except_scroll().tooltip(|_, cx| Hint::view(say!("Stop the lead agent"), cx)).on_click(cx.listener(|this, _, _, _| this.send(talk::wire::Command::Stop))))
            });
        titlebar::grip(bar, cx)
    }

    pub fn work_page(&mut self, scene: &Scene, width: f32, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> Div {
        let main = div().flex().flex_col().flex_1().min_w_0().h_full().child(self.header(scene, width, theme, cx)).children(self.moved_note(theme, cx)).children(scene.request.as_ref().and_then(|request| self.clash_note(request, theme, cx))).children(scene.message.clone().filter(|_| scene.map.is_some()).map(|text| {
            div().flex_none().mx(px(20.)).mb(px(10.)).px(px(12.)).py(px(7.)).rounded(px(8.)).text_size(px(13.)).bg(mix(theme.fail, 0.1, theme.panel)).child(text)
        }));
        let page = div().relative().flex_1().min_h_0();
        let request = scene.request.as_ref();
        main.child(match (self.tab_of(scene), &scene.map) {
            (Tab::Results, _) if self.results.changes().is_some() => {
                let bar = request.map(|request| self.bar(request, theme, cx));
                page.children(self.results_page(width, bar, theme, window, cx)).children(self.notice(theme, cx))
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
    fn map(&mut self, map: &Map, request: Option<&Request>, join: Option<&Join>, width: f32, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let panel = map.detail.as_ref().map(|detail| self.task_panel(detail, theme, cx).into_any_element());
        let covered = if panel.is_some() { task::WIDTH } else { 0. };
        let dock = self.dock(Some(map), request, join, theme, cx);
        let below = if dock.is_some() { self.talk.dock_height() + talk::GAP } else { 0. };
        // 배율 조절이 이 배율을 보이므로 지도를 먼저 만든다.
        let graph = self.graph(map, width, [covered, below], theme, cx);
        // 판은 지도를 밀지 않고 위에 뜬다. 보던 카드가 제자리에 남는다.
        let over = div().relative().flex_1().min_w_0().h_full().child(self.zoom_bar(below > 0. && width - covered < 1000., theme, cx)).children(dock).children(self.notice(theme, cx));
        div().size_full().child(graph).child(div().absolute().inset_0().flex().child(over).children(panel))
    }
}
