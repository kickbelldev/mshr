//! 지도 오른쪽에 뜨는 판: 고른 작업의 상세, 또는 지금까지 오간 말.

use gpui::{AnyElement, ClickEvent, Context, Div, FontWeight, SharedString, Stateful, Window, div, prelude::*, px};

use crate::{
    app::Desk,
    parts::{CLOSE, blocks, chip, floating, heading, mark, plain, row},
    scene::{Detail, Party, Request, Said, Section, Talk},
    theme::{MONO, Theme, mix},
};

/// 판과 그 오른쪽 여백.
pub const WIDTH: f32 = 356.;

impl Desk {
    pub fn panel(&self, title: SharedString, body: Stateful<Div>, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        div().flex_none().w(px(WIDTH)).h_full().pr(px(16.)).pb(px(16.)).child(
            floating(theme)
                .flex()
                .flex_col()
                .size_full()
                .overflow_hidden()
                .child(
                    div()
                        .flex()
                        .flex_none()
                        .items_start()
                        .gap(px(8.))
                        .pl(px(18.))
                        .pr(px(10.))
                        .pt(px(12.))
                        .pb(px(8.))
                        .child(div().flex_1().min_w_0().pt(px(3.)).text_size(px(15.)).line_height(px(21.)).font_weight(FontWeight::SEMIBOLD).child(title))
                        .child(plain("close", CLOSE, theme).on_click(cx.listener(|this, _, _, cx| this.close(cx)))),
                )
                .child(body.flex().flex_col().flex_1().min_h_0().gap(px(14.)).px(px(18.)).pb(px(18.)).overflow_y_scroll().text_size(px(13.)).line_height(px(19.5))),
        )
    }

    pub fn open(&self, id: &SharedString, cx: &mut Context<Self>) -> impl Fn(&ClickEvent, &mut Window, &mut gpui::App) + 'static {
        let id = id.clone();
        cx.listener(move |this, _, _, cx| this.go_to(&id, cx))
    }

    pub fn party(&self, id: String, party: &Party, theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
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

    /// 리드와 나눈 말, 그 아래에 에이전트끼리 나눈 말.
    pub fn talk(&self, request: Option<&Request>, messages: &[Said], theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        div()
            .id("talk")
            .track_scroll(&self.talk_scroll)
            .children(request.into_iter().flat_map(|request| bubbles(request, theme)))
            .when(!messages.is_empty(), |this| {
                this.when(request.is_some(), |this| this.child(heading("Between agents", Some(messages.len()), theme).pt(px(14.)).border_t_1().border_color(theme.line)))
                    .children(messages.iter().enumerate().map(|(i, said)| self.said(format!("said/{i}"), said, theme, cx)))
            })
    }

    pub fn detail(&self, detail: &Detail, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let section = |title: AnyElement| div().flex().flex_col().gap(px(5.)).pt(px(12.)).border_t_1().border_color(theme.line).child(title);
        let name = |text: SharedString| div().text_size(px(12.)).text_color(theme.faint).child(text).into_any_element();
        div()
            .id("detail")
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap_x(px(12.))
                    .gap_y(px(4.))
                    .children(detail.chips.iter().map(|c| chip(c.text.clone(), c.tone, theme)))
                    .children(detail.id.clone().map(|id| chip(id, None, theme).font_family(MONO).text_size(px(11.5)))),
            )
            .children(detail.sections.iter().enumerate().map(|(i, Section { title, blocks: written, rows, error })| {
                section(name(title.clone()))
                    .children(written.as_ref().map(|b| blocks(format!("section/{i}"), b, theme).when(*error, |this| this.p(px(8.)).rounded(px(6.)).bg(mix(theme.fail, 0.09, theme.panel)))))
                    .children(rows.iter().flatten().map(|n| {
                        row(SharedString::from(format!("section/{i}/{}", n.id)), n, None, theme).rounded(px(6.)).mx(px(-6.)).px(px(6.)).py(px(4.)).on_click(self.open(&n.id, cx))
                    }))
            }))
            .when(!detail.messages.is_empty(), |this| {
                this.child(section(name("Messages".into())).gap(px(12.)).children(detail.messages.iter().enumerate().map(|(i, said)| self.said(format!("detail/said/{i}"), said, theme, cx))))
            })
    }
}

/// 사용자가 한 말은 바탕을 깔아 구분한다. 리드가 오류로 멈췄으면 마지막 말이 그 오류다.
pub fn bubbles(request: &Request, theme: &Theme) -> Vec<Div> {
    let last = request.talk.len().saturating_sub(1);
    let bubble = |(i, talk): (usize, &Talk)| {
        blocks(format!("talk/{i}"), &talk.text, theme)
            .flex_none()
            .when(talk.mine, |this| this.px(px(12.)).py(px(9.)).rounded(px(10.)).bg(theme.sunken))
            .when(request.failed && !talk.mine && i == last, |this| this.p(px(10.)).rounded(px(8.)).bg(mix(theme.fail, 0.09, theme.panel)))
    };
    request.talk.iter().enumerate().map(bubble).collect()
}
