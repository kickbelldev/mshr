//! 태스크를 다시 돌리기 전에, 그러면 달라지는 나머지를 보이고 묻는 창.

use gpui::{Context, Div, FontWeight, IntoElement, div, prelude::*, px};

use crate::{
    app::Desk,
    features::talk::wire::{Affected, Command, Weighed},
    lib::{
        parts::{button, mark, over, primary, sheet, status},
        theme::{MONO, Theme},
        wire::Row,
    },
};

impl Desk {
    pub fn weighed(&mut self, weighed: Weighed, cx: &mut Context<Self>) {
        self.talk.rerunning = Some(weighed);
        cx.notify();
    }

    /// 다시 돌리지 않기로 한다. 묻고 있지 않았으면 false.
    pub fn keep_results(&mut self, cx: &mut Context<Self>) -> bool {
        let asking = self.talk.rerunning.take().is_some();
        if asking {
            self.task.failed();
            cx.notify();
        }
        asking
    }

    pub fn rerun_sheet(&self, theme: &Theme, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let asked = self.talk.rerunning.as_ref().filter(|_| self.on_work())?;
        let ids = asked.ids.clone();
        let buttons = div()
            .flex()
            .justify_end()
            .gap(px(8.))
            .pt(px(8.))
            .child(button("cancel", theme).child(say!("Cancel")).on_click(cx.listener(|this, _, _, cx| {
                this.keep_results(cx);
            })))
            .child(primary("rerun", true, theme).child(say!("Run again")).on_click(cx.listener(move |this, _, _, cx| {
                this.talk.rerunning = None;
                this.send(Command::Again { ids: ids.clone(), sure: true });
                cx.notify();
            })));
        let card = sheet("rerunning", 440., theme)
            .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                this.keep_results(cx);
            }))
            .child(div().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).line_clamp(3).child(asked.title.clone()))
            .children(asked.groups.iter().map(|group| affected(group, theme)))
            .children(asked.kept.clone().map(|kept| div().pt(px(6.)).text_size(px(12.5)).text_color(theme.muted).child(kept)))
            .child(buttons);
        Some(over(card))
    }
}

fn affected(group: &Affected, theme: &Theme) -> Div {
    div()
        .flex()
        .flex_col()
        .gap(px(2.))
        .pt(px(6.))
        .child(div().pb(px(2.)).text_size(px(12.5)).text_color(theme.muted).child(group.label.clone()))
        .children(group.rows.iter().map(|row| task(row, theme)))
        .children(group.more.clone().map(|more| div().pl(px(26.)).text_size(px(12.5)).text_color(theme.muted).child(more)))
}

/// 지도의 카드와 같은 차례로: 무엇이 하는 태스크인지, 이름, 지금 상태.
fn task(row: &Row, theme: &Theme) -> Div {
    div()
        .flex()
        .items_center()
        .gap(px(10.))
        .h(px(26.))
        .text_size(px(13.5))
        .child(mark(&row.mark, 16., theme))
        .child(div().flex_1().min_w_0().truncate().when(row.mono, |this| this.font_family(MONO).text_size(px(12.5))).child(row.title.clone()))
        .child(status(row, 14., theme))
}
