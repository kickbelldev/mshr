//! 그래프 옆 칸: 고른 작업의 상세, 없으면 사용자가 답할 것과 일하는 에이전트, 오간 말.

use gpui::{AnyElement, ClickEvent, Context, Div, FontWeight, SharedString, Window, div, prelude::*, px};

use crate::{
    app::{Desk, Draft},
    parts::{CLOSE, STAR, blocks, button, chip, heading, icon, mark, row},
    scene::{Ask, AskKind, Detail, Map, Party, ReplyKind, Request, Row, Said},
    theme::{Theme, mix},
};

pub const WIDTH: f32 = 340.;
const GUTTER: f32 = 20.;

impl Desk {
    pub fn side(&self, map: &Map, request: Option<&Request>, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let column = div().id("side").flex().flex_col().flex_none().w(px(WIDTH)).h_full().overflow_y_scroll().border_l_1().border_color(theme.line).bg(theme.panel);
        match &map.detail {
            Some(detail) => {
                let ask = map.asks.iter().find(|ask| ask.id.as_ref() == Some(&detail.row.id));
                column.child(self.detail(detail, ask, theme, cx))
            }
            None => column
                .when(!map.asks.is_empty(), |this| this.child(self.for_you(&map.asks, theme, cx)))
                .children(request.map(|request| {
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(10.))
                        .px(px(GUTTER))
                        .py(px(14.))
                        .border_b_1()
                        .border_color(theme.line)
                        .text_size(px(13.))
                        .line_height(px(19.5))
                        .child(heading("Request", None, theme))
                        .child(self.request(request, theme, cx))
                }))
                .child(self.crew(&map.crew, theme, cx))
                .when(!map.messages.is_empty(), |this| {
                    this.child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(12.))
                            .px(px(GUTTER))
                            .py(px(14.))
                            .border_t_1()
                            .border_color(theme.line)
                            .child(heading("Messages", Some(map.messages.len()), theme))
                            .children(map.messages.iter().enumerate().map(|(i, said)| self.said(format!("said/{i}"), said, theme, cx))),
                    )
                }),
        }
    }

    fn open(&self, id: &SharedString, cx: &mut Context<Self>) -> impl Fn(&ClickEvent, &mut Window, &mut gpui::App) + 'static {
        let id = id.clone();
        cx.listener(move |this, _, _, cx| this.go_to(&id, cx))
    }

    fn crew(&self, crew: &[Row], theme: &Theme, cx: &mut Context<Self>) -> Div {
        div()
            .flex()
            .flex_col()
            .py(px(14.))
            .child(heading("Agents", Some(crew.len()), theme).px(px(GUTTER)).pb(px(6.)))
            .when(crew.is_empty(), |this| this.child(div().px(px(GUTTER)).text_size(px(12.8)).text_color(theme.muted).child("No agent is working right now.")))
            .children(crew.iter().map(|n| row(SharedString::from(format!("crew/{}", n.id)), n, None, theme).px(px(GUTTER)).py(px(7.)).on_click(self.open(&n.id, cx))))
    }

    fn party(&self, id: String, party: &Party, theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
        let named = div().id(SharedString::from(id)).flex().items_center().gap(px(5.)).min_w_0().children(party.mark.as_ref().map(|m| mark(m, 14., theme))).child(div().min_w_0().truncate().child(party.name.clone()));
        match &party.id {
            Some(id) => named.cursor_pointer().hover(|style| style.underline()).on_click(self.open(id, cx)).into_any_element(),
            None => named.into_any_element(),
        }
    }

    fn said(&self, id: String, said: &Said, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let to = match said.to.as_slice() {
            [one] => self.party(format!("{id}/to"), one, theme, cx),
            many => div().child(format!("{} agents", many.len())).into_any_element(),
        };
        div()
            .flex()
            .flex_col()
            .gap(px(4.))
            .text_size(px(12.8))
            .line_height(px(19.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .text_size(px(12.))
                    .text_color(theme.muted)
                    .child(self.party(format!("{id}/from"), &said.from, theme, cx))
                    .child("→")
                    .child(to)
                    .child(div().flex_1())
                    .child(div().flex_none().child(said.when.clone())),
            )
            .child(blocks(format!("{id}/text"), &said.text, theme))
            .children(said.answer.as_ref().map(|answer| {
                div().pl(px(10.)).border_l_2().border_color(theme.line_strong).text_color(theme.muted).child(blocks(format!("{id}/answer"), answer, theme))
            }))
            .children(said.note.clone().map(|note| div().text_size(px(12.)).text_color(theme.muted).child(note)))
    }

    fn for_you(&self, asks: &[Ask], theme: &Theme, cx: &mut Context<Self>) -> Div {
        div()
            .flex()
            .flex_col()
            .flex_none()
            .bg(mix(theme.wait, 0.07, theme.panel))
            .border_b_1()
            .border_color(theme.line)
            .child(heading("For you", Some(asks.len()), theme).px(px(GUTTER)).pt(px(14.)).pb(px(8.)))
            .children(asks.iter().enumerate().map(|(i, ask)| {
                div()
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .px(px(GUTTER))
                    .pb(px(16.))
                    .when(i > 0, |this| this.border_t_1().border_color(theme.line).pt(px(14.)))
                    .child(div().flex().text_size(px(12.5)).text_color(theme.muted).child(self.party(format!("ask/{}", ask.key), &ask.who, theme, cx)))
                    .child(self.ask(ask, theme, cx))
            }))
    }

    /// 물음 하나와 답할 칸.
    fn ask(&self, ask: &Ask, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let body = div()
            .flex()
            .flex_col()
            .gap(px(8.))
            .text_size(px(13.))
            .line_height(px(19.5))
            .child(blocks(format!("{}/question", ask.key), &ask.question, theme).text_size(px(14.)).font_weight(FontWeight::SEMIBOLD))
            .when(!ask.context.is_empty(), |this| this.child(blocks(format!("{}/context", ask.key), &ask.context, theme).text_color(theme.muted)))
            .when(!ask.basis.is_empty(), |this| {
                this.child(
                    div().flex().flex_col().gap(px(2.)).child(div().text_size(px(12.)).text_color(theme.muted).font_weight(FontWeight::SEMIBOLD).child("Results it builds on")).children(
                        ask.basis.iter().map(|b| {
                            row(SharedString::from(format!("{}/{}", ask.key, b.row.id)), &b.row, b.summary.clone(), theme).rounded(px(6.)).py(px(5.)).on_click(self.open(&b.row.id, cx))
                        }),
                    ),
                )
            });
        let Some(draft) = self.drafts.get(&ask.key) else { return body };
        let text = draft.input.read(cx).text().to_string();
        let rule = mix(theme.ink, 0.12, mix(theme.wait, 0.07, theme.panel));
        body.when(!ask.options.is_empty(), |this| {
            this.child(div().flex().flex_col().border_t_1().border_color(rule).children(ask.options.iter().enumerate().map(|(i, option)| {
                let on = *text == *option.pick;
                let (key, pick) = (ask.key.clone(), option.pick.clone());
                div()
                    .id(SharedString::from(format!("{}/option/{i}", ask.key)))
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .py(px(8.))
                    .px(px(2.))
                    .border_b_1()
                    .border_color(rule)
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, window, cx| this.write(&key, &pick, window, cx)))
                    .child(div().flex_none().size(px(16.)).rounded_full().map(|dot| if on { dot.border(px(5.)).border_color(theme.ink) } else { dot.border(px(1.5)).border_color(theme.muted) }))
                    .child(div().flex_1().min_w_0().when(on, |this| this.font_weight(FontWeight::SEMIBOLD)).child(option.text.clone()))
                    .when(option.recommended, |this| {
                        this.child(div().flex().flex_none().items_center().gap(px(3.)).text_size(px(11.5)).text_color(theme.muted).child(icon(STAR, 12., 2., theme.muted)).child("Recommended"))
                    })
            })))
        })
        .child(draft.input.clone())
        .child(self.send_row(ask, draft, text.trim().is_empty(), theme, cx))
    }

    fn send_row(&self, ask: &Ask, draft: &Draft, empty: bool, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let act = |label: &'static str, kind: ReplyKind, primary: bool, off: bool, cx: &mut Context<Self>| {
            let key = ask.key.clone();
            button(SharedString::from(format!("{}/{label}", ask.key)), theme)
                .font_weight(FontWeight::SEMIBOLD)
                .when(primary && !off, |this| this.bg(theme.ink).border_color(theme.ink).text_color(theme.panel))
                .when(off, |this| this.cursor_default().border_color(gpui::transparent_black()).bg(mix(theme.ink, 0.08, theme.panel)).text_color(theme.muted))
                .when(!off, |this| this.on_click(cx.listener(move |this, _, window, cx| this.reply(&key, kind, window, cx))))
                .child(label)
        };
        let row = div().flex().items_center().justify_end().gap(px(6.)).child(div().flex_1().min_w_0().text_size(px(12.)).text_color(theme.fail).children(draft.error.clone()));
        if draft.sending {
            return row.child(div().text_size(px(12.8)).text_color(theme.muted).child("Sending…"));
        }
        match ask.kind {
            AskKind::Answer => row.child(act("Send", ReplyKind::Answer, true, empty, cx)),
            AskKind::Approval => row.child(act("Reject", ReplyKind::Reject, false, false, cx)).child(act("Approve", ReplyKind::Approve, true, false, cx)),
        }
    }

    fn detail(&self, detail: &Detail, ask: Option<&Ask>, theme: &Theme, cx: &mut Context<Self>) -> Div {
        div()
            .flex()
            .flex_col()
            .gap(px(14.))
            .p(px(GUTTER))
            .pt(px(14.))
            .text_size(px(13.))
            .line_height(px(19.5))
            .child(
                div()
                    .flex()
                    .items_start()
                    .gap(px(8.))
                    .child(div().flex_1().min_w_0().pt(px(3.)).text_size(px(15.)).line_height(px(21.)).font_weight(FontWeight::BOLD).child(detail.row.title.clone()))
                    .child(button("close", theme).px(px(0.)).child(icon(CLOSE, 14., 2., theme.muted)).on_click(cx.listener(|this, _, _, cx| this.close(cx)))),
            )
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap_x(px(12.))
                    .gap_y(px(4.))
                    .children(detail.chips.iter().map(|c| chip(c.text.clone(), c.tone, theme)))
                    .children(detail.id.clone().map(|id| chip(id, None, theme).font_family(crate::theme::MONO).text_size(px(11.5)))),
            )
            .children(ask.map(|ask| self.ask(ask, theme, cx)))
            .when(!detail.messages.is_empty(), |this| {
                this.child(heading("Messages", Some(detail.messages.len()), theme)).children(detail.messages.iter().enumerate().map(|(i, said)| self.said(format!("detail/said/{i}"), said, theme, cx)))
            })
            // 물음은 위의 답할 칸에 이미 있다.
            .children(detail.sections.iter().enumerate().filter(|(_, s)| ask.is_none() || &*s.title != "Question").map(|(i, section)| {
                div()
                    .flex()
                    .flex_col()
                    .gap(px(5.))
                    .pt(px(12.))
                    .border_t_1()
                    .border_color(theme.line)
                    .child(div().text_size(px(12.5)).text_color(theme.muted).font_weight(FontWeight::SEMIBOLD).child(section.title.clone()))
                    .children(section.blocks.as_ref().map(|b| {
                        blocks(format!("section/{i}"), b, theme)
                            .when(section.error, |this| this.p(px(8.)).rounded(px(6.)).bg(mix(theme.fail, 0.09, theme.panel)))
                    }))
                    .children(section.rows.iter().flatten().map(|n| {
                        row(SharedString::from(format!("section/{i}/{}", n.id)), n, None, theme).rounded(px(6.)).mx(px(-6.)).px(px(6.)).py(px(4.)).on_click(self.open(&n.id, cx))
                    }))
            }))
    }
}
