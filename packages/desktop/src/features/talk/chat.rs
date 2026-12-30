//! 대화 탭: 리드와 나눈 말과 리드가 지금 하는 일, 그 아래에 에이전트끼리 나눈 말.

use gpui::{Context, Div, div, prelude::*, px};

use crate::{
    app::Desk,
    features::talk::{dock::{GAP, WIDTH}, wire::Request},
    lib::{
        parts::{blocks, heading, mark, state},
        pick,
        theme::{Theme, mix},
        wire::{Said, Tone},
    },
};

impl Desk {
    pub fn chat(&self, request: Option<&Request>, messages: &[Said], theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let doing = request.and_then(|request| {
            let doing = request.doing.clone()?;
            Some(
                div()
                    .flex()
                    .items_center()
                    .gap(px(14.))
                    .text_size(px(13.5))
                    .text_color(theme.muted)
                    .child(if request.working { state(Tone::Working, "working", "", 18., theme).into_any_element() } else { mark(&request.agent, 18., theme) })
                    .child(div().flex_1().min_w_0().truncate().child(doing))
                    .children(self.lead_action(request, theme, cx)),
            )
        });
        let agents = messages.iter().enumerate().map(|(i, said)| self.said(format!("said/{i}"), said, theme, cx)).collect::<Vec<_>>();
        let title = (request.is_some() && !agents.is_empty()).then(|| heading(say!("Between agents"), Some(agents.len()), theme).mt(px(14.)).pt(px(18.)).border_t_1().border_color(theme.line));
        // 결과는 마지막 말 아래에 이어서 보인다.
        let results = request.and_then(|request| request.report.as_ref()).map(|report| self.results(report, theme, cx)).filter(|results| !results.is_empty()).map(|results| div().flex().flex_col().pl(px(24.)).children(results));
        // 마지막 말로 스크롤할 수 있게 한 줄씩 바로 넣는다.
        let lines = request.into_iter().flat_map(|request| bubbles(request, theme)).chain(results).chain(doing).chain(title).chain(agents);
        let page = div()
            .id("chat")
            .size_full()
            .overflow_y_scroll()
            .track_scroll(&self.talk.chat_scroll)
            .flex()
            .flex_col()
            .items_center()
            .gap(px(20.))
            .px(px(32.))
            .pt(px(24.))
            .pb(px(if request.is_some() { self.talk.dock_height + GAP } else { 24. }))
            .text_size(px(14.5))
            .line_height(px(24.))
            .children(lines.map(|line| line.flex_none().w_full().max_w(px(WIDTH))));
        pick::area("chat", self.talk.chat_scroll.clone(), &self.focus, page)
    }

    /// 리드의 마지막 말부터 보인다.
    pub fn chat_to_end(&self) {
        let last = self.request().map_or(0, |request| request.talk.len().saturating_sub(1));
        self.talk.chat_scroll.scroll_to_item(last);
    }
}

/// 사용자가 한 말은 오른쪽에 바탕을 깔고, 리드가 한 말은 로고 옆에 그대로 쓴다. 실패했다는 말에도 바탕을 깐다.
fn bubbles(request: &Request, theme: &Theme) -> Vec<Div> {
    let mut before = true;
    let mut lines = vec![];
    for (i, talk) in request.talk.iter().enumerate() {
        let text = blocks(format!("talk/{i}"), &talk.text, theme).gap(px(10.));
        lines.push(if talk.mine {
            div().flex().justify_end().child(text.max_w(px(500.)).px(px(16.)).py(px(9.)).rounded(px(18.)).bg(theme.tint(0.065, theme.bg)))
        } else {
            // 이어서 한 말에는 로고를 되풀이하지 않는다.
            let logo = div().flex_none().w(px(18.)).pt(px(3.)).when(before, |this| this.child(mark(&request.agent, 18., theme)));
            let text = text.flex_1().when(talk.failed, |this| this.px(px(12.)).py(px(10.)).rounded(px(10.)).bg(mix(theme.fail, 0.09, theme.panel)));
            div().flex().items_start().gap(px(14.)).child(logo).child(text)
        });
        before = talk.mine;
    }
    lines
}
