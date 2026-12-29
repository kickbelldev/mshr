//! 사본(worktree)에서 고친 것을 내 폴더나 새 브랜치에 넣는 단추. 어느 탭을 보든 위쪽의 같은 자리에 있다.

use gpui::{ClickEvent, Context, Div, div, prelude::*, px};

use crate::{
    app::{Desk, Hint},
    parts::{BRANCH, button, plain, primary},
    scene::{Command, Request, TakeHow},
    theme::Theme,
};

impl Desk {
    pub fn apply_buttons(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        request.take.as_ref().filter(|take| take.clash.is_none())?;
        let press = |how: TakeHow| cx.listener(move |this: &mut Self, _: &ClickEvent, _, cx| this.apply(how, cx));
        let branch = plain("branch", BRANCH, theme).tooltip(|_, cx| Hint::view(say!("Put it on a new branch instead"), cx)).on_click(press(TakeHow::Branch));
        let apply = match (self.applying, request.action) {
            (true, _) => primary("apply", false, theme).child(say!("Applying…")),
            // 멈춘 일은 이어서 하는 것이 먼저다.
            (_, Some(_)) => button("apply", theme).child(say!("Apply to my folder")).on_click(press(TakeHow::Apply)),
            _ => primary("apply", true, theme).child(say!("Apply to my folder")).on_click(press(TakeHow::Apply)),
        };
        Some(div().flex().flex_none().items_center().gap(px(6.)).when(!self.applying, |this| this.child(branch)).child(apply))
    }

    /// 나도 같은 곳을 고쳐 넣지 못했을 때.
    pub fn clash_note(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let clash = request.take.as_ref()?.clash.clone()?;
        let combine = primary("combine", !self.applying, theme)
            .h(px(28.))
            .child(say!("Let the lead combine them"))
            .when(!self.applying, |this| this.on_click(cx.listener(|this, _, _, cx| this.apply(TakeHow::Combine, cx))));
        Some(
            div()
                .flex()
                .flex_none()
                .items_center()
                .gap(px(8.))
                .mx(px(20.))
                .mb(px(10.))
                .pl(px(12.))
                .pr(px(6.))
                .py(px(6.))
                .rounded(px(8.))
                .text_size(px(13.))
                .bg(theme.sunken)
                .child(div().flex_1().min_w_0().child(clash))
                .child(combine),
        )
    }

    fn apply(&mut self, how: TakeHow, cx: &mut Context<Self>) {
        self.applying = true;
        self.send(Command::Take { how });
        cx.notify();
    }
}
