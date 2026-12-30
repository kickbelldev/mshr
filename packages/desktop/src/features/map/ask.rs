//! 사용자가 답할 것 하나: 물음, 고를 것, 쓰는 칸, 보내기. 카드 안과 아래쪽 칸이 같이 쓴다.

use gpui::{AnyElement, Context, Div, FontWeight, SharedString, div, prelude::*, px};

use crate::{
    app::Desk,
    features::map::{wire::{Ask, AskKind, ReplyKind}, Draft},
    lib::{
        parts::{blocks, button, primary, row, u},
        theme::Theme,
    },
};

impl Desk {
    pub fn ask(&self, ask: &Ask, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let long = |id: &str, body: Div| div().id(SharedString::from(format!("{}/{id}", ask.key))).max_h(u(170.)).overflow_y_scroll().child(body);
        let body = div()
            .flex()
            .flex_col()
            .gap(u(10.))
            .text_size(u(13.))
            .line_height(u(19.5))
            .child(long("question", blocks(format!("{}/question", ask.key), &ask.question, theme)).text_size(u(14.)).line_height(u(20.)).font_weight(FontWeight::SEMIBOLD))
            .when(!ask.context.is_empty(), |this| this.child(long("context", blocks(format!("{}/context", ask.key), &ask.context, theme)).text_color(theme.muted)))
            .when(!ask.basis.is_empty(), |this| {
                this.child(
                    div().flex().flex_col().gap(u(2.)).child(div().text_size(u(12.)).text_color(theme.faint).child(say!("Results it builds on"))).children(ask.basis.iter().map(|basis| {
                        row(SharedString::from(format!("{}/{}", ask.key, basis.row.id)), &basis.row, basis.summary.clone(), theme)
                            .rounded(u(6.))
                            .py(u(4.))
                            .on_click(self.open(&basis.row.id, cx))
                    })),
                )
            });
        let Some(draft) = self.drafts.get(&ask.key) else { return body };
        let empty = draft.input.read(cx).text().trim().is_empty();
        body.when(!ask.options.is_empty(), |this| this.child(self.options(ask, draft, theme, cx))).child(draft.input.clone()).child(self.answers(ask, draft, empty, theme, cx))
    }

    fn options(&self, ask: &Ask, draft: &Draft, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let written = draft.input.read(cx).text().to_string();
        div().flex().flex_col().children(ask.options.iter().enumerate().map(|(i, option)| {
            let on = *written == *option.pick;
            let (key, pick) = (ask.key.clone(), option.pick.clone());
            div()
                .id(SharedString::from(format!("{}/option/{i}", ask.key)))
                .flex()
                .gap(u(10.))
                .py(u(8.))
                .border_t_1()
                .border_color(theme.line)
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, window, cx| this.write(&key, &pick, window, cx)))
                .child(
                    div().flex_none().size(u(15.)).mt(u(2.)).rounded_full().map(|dot| if on { dot.border(u(4.5)).border_color(theme.ink) } else { dot.border(u(1.5)).border_color(theme.faint) }),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                        .child(option.text.clone())
                        .when(option.recommended, |this| this.child(div().text_size(u(12.)).line_height(u(17.)).font_weight(FontWeight::NORMAL).text_color(theme.faint).child(say!("Recommended")))),
                )
        }))
    }

    fn answers(&self, ask: &Ask, draft: &Draft, empty: bool, theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
        let line = div().flex().items_center().justify_end().gap(u(6.)).min_h(u(32.)).child(div().flex_1().min_w_0().text_size(u(12.)).text_color(theme.fail).children(draft.error.clone()));
        if draft.sending {
            return line.child(div().text_color(theme.muted).child(say!("Sending…"))).into_any_element();
        }
        let id = |label: &str| SharedString::from(format!("{}/{label}", ask.key));
        let reply = |kind: ReplyKind| {
            let key = ask.key.clone();
            cx.listener(move |this, _, window, cx| this.reply(&key, kind, window, cx))
        };
        match ask.kind {
            AskKind::Answer => line.child(primary(id("send"), !empty, theme).child(say!("Send")).when(!empty, |this| this.on_click(reply(ReplyKind::Answer)))),
            AskKind::Approval => line
                .child(button(id("reject"), theme).child(say!("Reject")).on_click(reply(ReplyKind::Reject)))
                .child(primary(id("approve"), true, theme).child(say!("Approve")).on_click(reply(ReplyKind::Approve))),
        }
        .into_any_element()
    }

    /// 아래쪽 칸에 놓는, 카드에 자리가 없는 물음들.
    pub fn loose_asks<'a>(&self, asks: impl Iterator<Item = &'a Ask>, theme: &Theme, cx: &mut Context<Self>) -> Vec<Div> {
        asks.map(|ask| {
            div()
                .flex()
                .flex_col()
                .gap(px(8.))
                .child(div().flex().text_size(px(12.)).text_color(theme.muted).child(self.party(format!("ask/{}", ask.key), &ask.who, theme, cx)))
                .child(self.ask(ask, theme, cx))
        })
        .collect()
    }
}
