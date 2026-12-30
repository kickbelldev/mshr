//! 고친 폴더를 쓰던 편집기나 터미널에서 연다. 어떤 앱이 깔렸고 어느 폴더를 열지는 백본(bridge/lib/openers.ts)이 정한다.

use gpui::{Context, Div, SharedString, deferred, div, prelude::*};

use crate::{
    app::Desk,
    features::handover::wire::{Command, OpenerKind},
    lib::{
        parts::{CODE, FOLDER, OUT, PROMPT, Hint, icon, menu_item, plain},
        theme::Theme,
    },
};

/// 위쪽 단추에서 펼친 목록.
#[derive(Clone, Copy, PartialEq)]
pub enum Unfolded {
    Open,
    Apply,
}

impl Desk {
    /// 마지막으로 쓴 앱. 아직 없거나 지웠으면 목록의 첫 앱이다.
    fn usual(&self) -> Option<&SharedString> {
        let ids = || self.works.openers.iter().map(|opener| &opener.id);
        ids().find(|id| Some(*id) == self.handover.opener.as_ref()).or_else(|| ids().next())
    }

    pub fn open_folder(&mut self, cx: &mut Context<Self>) {
        if let Some(app) = self.usual().cloned().filter(|_| self.on_work()) {
            self.launch(app, cx);
        }
    }

    fn launch(&mut self, app: SharedString, cx: &mut Context<Self>) {
        self.handover.unfolded = None;
        self.handover.opener = Some(app.clone());
        self.send(Command::Launch { app });
        cx.notify();
    }

    pub fn open_button(&self, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let usual = self.usual()?;
        let open = self.handover.unfolded == Some(Unfolded::Open);
        let list = open.then(|| {
            self.folding("openers", theme, cx).children(self.works.openers.iter().map(|opener| {
                let id = opener.id.clone();
                let path = match opener.kind {
                    OpenerKind::Editor => CODE,
                    OpenerKind::Terminal => PROMPT,
                    OpenerKind::Folder => FOLDER,
                };
                menu_item(SharedString::from(format!("open/{id}")), theme)
                    .child(icon(path, 15., 1.8, theme.ink))
                    .child(div().flex_1().child(opener.label.clone()))
                    .when(id == *usual, |this| this.child(div().text_color(theme.muted).child(if cfg!(target_os = "macos") { "⌘O" } else { "Ctrl+O" })))
                    .on_click(cx.listener(move |this, _, _, cx| this.launch(id.clone(), cx)))
            }))
        });
        let button = plain("open-in", OUT, theme).when(!open, |this| this.tooltip(|_, cx| Hint::view(say!("Open the folder in another app"), cx)).on_click(cx.listener(|this, _, _, cx| this.unfold(Unfolded::Open, cx))));
        Some(div().relative().flex_none().child(button).children(list.map(deferred)))
    }
}
