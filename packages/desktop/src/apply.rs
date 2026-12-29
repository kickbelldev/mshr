//! 사본(worktree)에서 고친 것을 내 폴더, 새 브랜치, 풀 리퀘스트에 넣는 단추. 어느 탭을 보든 위쪽의 같은 자리에 있다.

use gpui::{Context, Div, SharedString, Stateful, deferred, div, prelude::*, px};

use crate::{
    app::Desk,
    open::Unfolded,
    parts::{BRANCH, CHEVRON, FOLDER, PULL, button, icon, menu, menu_item, primary},
    scene::{Command, Pull, Request, TakeHow},
    theme::Theme,
};

impl Desk {
    pub fn apply_buttons(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        // 멈춘 일은 이어서 하는 것이 먼저다.
        let first = request.action.is_none();
        let push = |id: &'static str| if first { primary(id, true, theme) } else { button(id, theme) };
        if let Some(doing) = self.applying {
            return Some(div().flex_none().child(primary("apply", false, theme).child(crate::words::say(doing))));
        }
        if request.waits {
            return Some(div().flex_none().child(button("propose", theme).child(say!("Make a pull request…")).on_click(cx.listener(|this, _, _, cx| this.propose(cx)))));
        }
        let take = request.take.as_ref().filter(|take| take.clash.is_none())?;
        let open = self.unfolded == Some(Unfolded::Apply);
        let apply = push("apply").rounded_r(px(0.)).child(say!("Apply to my folder")).on_click(cx.listener(|this, _, _, cx| this.apply(TakeHow::Apply, cx)));
        let edge = if first { theme.muted } else { theme.line_strong };
        let more = push("more-ways")
            .rounded_l(px(0.))
            .border_l_0()
            .px(px(6.))
            .min_w(px(28.))
            .child(icon(CHEVRON, 14., 2.2, if first { theme.panel } else { theme.ink }))
            .when(!open, |this| this.on_click(cx.listener(|this, _, _, cx| this.unfold(Unfolded::Apply, cx))));
        let ways = open.then(|| {
            let way = |id: &'static str, path: &'static str, text: SharedString| menu_item(id, theme).child(icon(path, 15., 1.8, theme.ink)).child(text);
            let pull = match &take.pull {
                Some(pull) => way("extend", PULL, say!("Add to pull request {pull}", pull = pull).into()).on_click(cx.listener(|this, _, _, cx| this.apply(TakeHow::Extend, cx))),
                None => way("propose", PULL, say!("Make a pull request…").into()).on_click(cx.listener(|this, _, _, cx| this.propose(cx))),
            };
            self.folding("ways", theme, cx)
                .child(way("to-folder", FOLDER, say!("Apply to my folder").into()).on_click(cx.listener(|this, _, _, cx| this.apply(TakeHow::Apply, cx))))
                .child(way("to-branch", BRANCH, say!("Make a new branch").into()).on_click(cx.listener(|this, _, _, cx| this.apply(TakeHow::Branch, cx))))
                .child(pull)
        });
        Some(div().relative().flex().flex_none().items_center().child(apply).child(div().w(px(1.)).h(px(32.)).bg(edge)).child(more).children(ways.map(deferred)))
    }

    /// 위쪽 단추 아래에 펼치는 목록. 밖을 누르면 접힌다.
    pub fn folding(&self, id: &'static str, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        menu(id, theme).absolute().top(px(38.)).right(px(0.)).min_w(px(200.)).on_mouse_down_out(cx.listener(|this, _, _, cx| {
            this.unfolded = None;
            cx.notify();
        }))
    }

    pub fn unfold(&mut self, which: Unfolded, cx: &mut Context<Self>) {
        self.unfolded = Some(which);
        cx.notify();
    }

    /// 올린 풀 리퀘스트로 가는 길.
    pub fn pull_link(&self, pull: &Pull, theme: &Theme) -> Stateful<Div> {
        let url = pull.url.clone();
        let ink = theme.ink;
        div()
            .id(pull.url.clone())
            .flex()
            .flex_none()
            .items_center()
            .gap(px(3.))
            .cursor_pointer()
            .hover(move |style| style.text_color(ink))
            .child(icon(PULL, 12., 2., theme.muted))
            .child(pull.label.clone())
            .on_click(move |_, _, cx| cx.open_url(&url))
    }

    /// 나도 같은 곳을 고쳐 넣지 못했을 때.
    pub fn clash_note(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> Option<Div> {
        let clash = request.take.as_ref()?.clash.clone()?;
        let combine = primary("combine", self.applying.is_none(), theme)
            .h(px(28.))
            .child(say!("Let the lead combine them"))
            .when(self.applying.is_none(), |this| this.on_click(cx.listener(|this, _, _, cx| this.apply(TakeHow::Combine, cx))));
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
        self.unfolded = None;
        self.applying = Some(match how {
            TakeHow::Apply | TakeHow::Combine => word!("Applying…"),
            TakeHow::Branch => word!("Making the branch…"),
            TakeHow::Extend => word!("Adding to the pull request…"),
        });
        self.send(Command::Take { how });
        cx.notify();
    }
}
