//! 대화 탭: 리드와 나눈 말과 리드가 지금 하는 일, 그 아래에 에이전트끼리 나눈 말.

use gpui::{Context, Div, Stateful, div, prelude::*, px};

use crate::{
    app::Desk,
    dock::{GAP, WIDTH},
    parts::{blocks, heading, mark, state},
    scene::{Request, Said, Talk, Tone},
    theme::{Theme, mix},
};

impl Desk {
    pub fn chat(&self, request: Option<&Request>, messages: &[Said], theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let doing = request.and_then(|request| {
            let doing = request.doing.clone()?;
            Some(
                div()
                    .flex()
                    .items_center()
                    .gap(px(9.))
                    .text_color(theme.muted)
                    .when(request.working, |this| this.child(state(Tone::Working, "working", "", 16., theme)))
                    .child(mark(&request.agent, 16., theme))
                    .child(div().flex_1().min_w_0().truncate().child(doing))
                    .children(self.lead_action(request, theme, cx)),
            )
        });
        let agents = messages.iter().enumerate().map(|(i, said)| self.said(format!("said/{i}"), said, theme, cx)).collect::<Vec<_>>();
        let title = (request.is_some() && !agents.is_empty()).then(|| heading(say!("Between agents"), Some(agents.len()), theme).mt(px(14.)).pt(px(18.)).border_t_1().border_color(theme.line));
        // 마지막 말로 스크롤할 수 있게 한 줄씩 바로 넣는다.
        let lines = request.into_iter().flat_map(|request| bubbles(request, theme)).chain(doing).chain(title).chain(agents);
        div()
            .id("chat")
            .size_full()
            .overflow_y_scroll()
            .track_scroll(&self.chat_scroll)
            .flex()
            .flex_col()
            .items_center()
            .gap(px(14.))
            .px(px(32.))
            .pt(px(24.))
            .pb(px(if request.is_some() { self.dock_height + GAP } else { 24. }))
            .line_height(px(21.))
            .children(lines.map(|line| line.flex_none().w_full().max_w(px(WIDTH))))
    }

    /// 리드의 마지막 말부터 보인다.
    pub fn chat_to_end(&self) {
        let last = self.request().map_or(0, |request| request.talk.len().saturating_sub(1));
        self.chat_scroll.scroll_to_item(last);
    }
}

/// 사용자가 한 말은 바탕을 깔아 구분한다. 리드가 오류로 멈췄으면 마지막 말이 그 오류다.
fn bubbles(request: &Request, theme: &Theme) -> Vec<Div> {
    let last = request.talk.len().saturating_sub(1);
    let bubble = |(i, talk): (usize, &Talk)| {
        blocks(format!("talk/{i}"), &talk.text, theme)
            .flex_none()
            .when(talk.mine, |this| this.px(px(12.)).py(px(9.)).rounded(px(10.)).bg(theme.sunken))
            .when(request.failed && !talk.mine && i == last, |this| this.p(px(10.)).rounded(px(8.)).bg(mix(theme.fail, 0.09, theme.panel)))
    };
    request.talk.iter().enumerate().map(bubble).collect()
}
