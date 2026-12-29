//! 왼쪽 칸: 새 요청 단추와 작업 목록. 무엇이 어떤 상태인지는 다리(bridge/works.ts)가 정한다.

use gpui::{AnyElement, Context, Div, FontWeight, div, prelude::*, px, svg};

use crate::{
    app::Desk,
    parts::{PLUS, button, heading, icon, logo, status},
    scene::{Command, Row, Tone, Work, Works},
    theme::{BRAND, Theme, loud, mix},
};

pub const WIDTH: f32 = 252.;

impl Desk {
    pub fn sidebar(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let list = div()
            .id("works")
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .px(px(8.))
            .children(works.groups.iter().map(|group| {
                div()
                    .flex()
                    .flex_col()
                    .gap(px(1.))
                    .pb(px(14.))
                    .child(heading(group.title.clone(), Some(group.works.len()), theme).text_size(px(12.)).text_color(theme.muted).px(px(10.)).pb(px(4.)))
                    .children(group.works.iter().map(|work| self.work(work, works, theme, cx)))
            }));
        div()
            .flex()
            .flex_col()
            .flex_none()
            .w(px(WIDTH))
            .h_full()
            .border_r_1()
            .border_color(theme.line)
            .bg(mix(theme.sunken, 0.5, theme.bg))
            .child(
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(px(8.))
                    .h(px(52.))
                    // 투명한 제목 줄 위에 그리므로 macOS의 창 단추 자리를 비운다.
                    .pl(px(if cfg!(target_os = "macos") { 84. } else { 18. }))
                    .pr(px(12.))
                    .child(svg().data(include_bytes!("../../../assets/brand/small/mark-24px-orange.svg")).size(px(22.)).flex_none().text_color(gpui::rgb(BRAND)))
                    .child(div().flex_1())
                    .child(
                        button("new", theme)
                            .px(px(9.))
                            .gap(px(5.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .when(self.composing(), |this| this.border_color(theme.ink))
                            .child(icon(PLUS, 14., 2.2, theme.ink))
                            .child("New")
                            .on_click(cx.listener(|this, _, window, cx| this.compose(window, cx))),
                    ),
            )
            .child(list)
    }

    fn work(&self, work: &Work, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> AnyElement {
        let here = work.key == works.at && !self.composing();
        let (tile, color) = theme.tile(work.tone, &work.look);
        // 상태 그림은 작업 카드와 같은 것을 쓴다.
        let row = Row { look: work.look.clone(), icon: work.icon.clone(), tone: work.tone, ..Default::default() };
        let key = work.key.clone();
        let hover = mix(theme.ink, 0.05, theme.bg);
        let (small, muted) = (px(12.), theme.muted);
        let line = || -> Div { div().flex().items_center().gap(px(5.)).min_w_0().text_size(small).line_height(px(17.)).text_color(muted) };
        div()
            .id(work.key.clone())
            .flex()
            .gap(px(9.))
            .px(px(10.))
            .py(px(8.))
            .rounded(px(8.))
            .cursor_pointer()
            .map(|this| if here { this.bg(theme.panel).shadow_xs() } else { this.hover(move |style| style.bg(hover)) })
            .on_click(cx.listener(move |this, _, window, cx| {
                this.leave_composer(window, cx);
                this.send(Command::Open { key: key.clone() });
                cx.notify();
            }))
            .child(div().flex().flex_none().items_center().justify_center().size(px(24.)).mt(px(1.)).rounded(px(7.)).bg(tile).child(status(&row, 14., color)))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .child(
                        div()
                            .flex()
                            .gap(px(6.))
                            .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).line_height(px(19.)).font_weight(FontWeight::SEMIBOLD).child(work.title.clone()))
                            .child(div().flex_none().text_size(px(11.5)).line_height(px(19.)).text_color(theme.faint).child(work.when.clone())),
                    )
                    .child(line().child(
                        div().min_w_0().truncate().child(work.detail.clone()).when(loud(work.tone) && work.tone != Tone::Working, |this| this.text_color(theme.tone_text(work.tone))),
                    ))
                    .child(line().children(work.logo.as_ref().map(|source| logo(source, 12.))).child(div().min_w_0().truncate().child(work.meta.clone()))),
            )
            .into_any_element()
    }
}
