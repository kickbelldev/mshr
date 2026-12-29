//! 작업 위쪽의 탭: 지도, 바뀐 코드, 리드와 나눈 말. 셋은 같은 작업을 보는 세 가지 방법이다.

use gpui::{Context, Div, FontWeight, SharedString, div, prelude::*, px};

use crate::{
    app::{Desk, Hint},
    parts::{CODE, GRAPH, TALK, icon},
    scene::Scene,
    theme::{Theme, mix},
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
    Code,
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
        if tab == Tab::Code && self.changes.is_none() {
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
    pub fn tabs(&self, scene: &Scene, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let request = scene.request.is_some();
        if !request && scene.map.as_ref().is_none_or(|map| map.messages.is_empty()) {
            return None;
        }
        let files = self.changes.as_ref().map(|changes| changes.files.len());
        let code = files.map(|files| format!("{files}").into());
        let on = self.tab_of(scene);
        let tab = |tab: Tab, path: &str, name: &'static str, count: Option<SharedString>, ready: bool, hint: &'static str| {
            let color = if !ready { theme.faint } else if on == tab { theme.ink } else { theme.muted };
            div()
                .id(name)
                .flex()
                .items_center()
                .gap(px(6.))
                .h(px(28.))
                .px(px(12.))
                .rounded(px(7.))
                .text_size(px(13.))
                .text_color(color)
                .when(!ready, |this| this.opacity(0.6))
                .when(on == tab, |this| this.bg(theme.raised).shadow_xs().font_weight(FontWeight::MEDIUM))
                .child(icon(path, 14., 2., color))
                .child(name)
                .children(count.map(|count| div().text_color(theme.muted).font_weight(FontWeight::NORMAL).child(count)))
                .tooltip(move |_, cx| Hint::view(hint, cx))
                .when(ready, |this| this.cursor_pointer().on_click(cx.listener(move |this, _, _, cx| this.show_tab(tab, cx))))
        };
        let map = tab(Tab::Map, GRAPH, say!("Map"), None, scene.map.is_some(), if scene.map.is_some() { key!("1") } else { say!("No plan yet") });
        let code = request.then(|| tab(Tab::Code, CODE, say!("Code"), code, files.is_some(), if files.is_some() { key!("2") } else { say!("No files changed yet") }));
        let chat = tab(Tab::Chat, TALK, say!("Chat"), None, true, key!("3"));
        Some(div().flex().flex_none().gap(px(2.)).p(px(3.)).rounded(px(9.)).bg(mix(theme.ink, 0.06, theme.bg)).child(map).children(code).child(chat))
    }
}
