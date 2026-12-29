//! 왼쪽 칸: 새 요청 단추와 작업 목록. 무엇이 어떤 상태인지는 다리(bridge/works.ts)가 정한다.

use gpui::{AnyElement, Context, Div, FontWeight, Stateful, div, prelude::*, px};

use crate::{
    app::Desk,
    parts::{BOOK, PLUS, button, heading, icon, state},
    scene::{Command, Tone, Work, Works},
    theme::{Theme, mix},
};

pub const WIDTH: f32 = 296.;

impl Desk {
    pub fn sidebar(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let groups: Vec<_> = works.groups.iter().map(|group| {
            div()
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(heading(group.title.clone(), Some(group.works.len()), theme).text_size(px(12.)).text_color(theme.muted).px(px(10.)).pb(px(4.)))
                .children(group.works.iter().map(|work| self.work(work, works, theme, cx)))
        }).collect();
        let hover = mix(theme.ink, 0.04, theme.side);
        div()
            .flex()
            .flex_col()
            .flex_none()
            .w(px(WIDTH))
            .h_full()
            .border_r_1()
            .border_color(theme.line)
            .bg(theme.side)
            .child(
                // 투명한 제목 줄 위에 그리므로 macOS의 창 단추 자리인 왼쪽을 비운다.
                div().flex().flex_none().items_center().justify_end().h(px(56.)).px(px(12.)).child(
                    button("new", theme)
                        .when(self.composing() && !self.shelf.open, |this| this.border_color(theme.ink))
                        .child(icon(PLUS, 15., 2.2, theme.ink))
                        .child("New")
                        .on_click(cx.listener(|this, _, window, cx| this.compose(window, cx))),
                ),
            )
            .child(div().id("works").flex().flex_col().flex_1().min_h_0().gap(px(18.)).px(px(8.)).pt(px(6.)).pb(px(16.)).overflow_y_scroll().children(groups))
            .child(
                div().flex_none().p(px(8.)).border_t_1().border_color(theme.line).child(
                    div()
                        .id("skills")
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .px(px(10.))
                        .h(px(34.))
                        .rounded(px(9.))
                        .text_size(px(13.))
                        .font_weight(FontWeight::MEDIUM)
                        .cursor_pointer()
                        .map(|this| if self.shelf.open { this.bg(theme.panel).shadow_xs() } else { this.hover(move |style| style.bg(hover)) })
                        .child(icon(BOOK, 16., 2., theme.muted))
                        .child(div().flex_1().child("Skills"))
                        // 읽어 달라는 초안은 사용자가 답할 것이다.
                        .child(match works.shelf.drafts.len() {
                            0 => div().font_weight(FontWeight::NORMAL).text_color(theme.muted).child(works.shelf.count().to_string()),
                            n => div().text_color(theme.tone_text(Tone::User)).child(format!("{n} to read")),
                        })
                        .on_click(cx.listener(|this, _, window, cx| this.open_shelf(window, cx))),
                ),
            )
    }

    fn work(&self, work: &Work, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let here = work.key == works.at && !self.composing() && !self.shelf.open;
        let key = work.key.clone();
        let hover = mix(theme.ink, 0.04, theme.side);
        let small = || div().text_size(px(12.)).line_height(px(17.)).text_color(theme.faint);
        // 끝난 일은 다 끝난 막대뿐이라 그리지 않는다.
        let track = (work.tone != Tone::Done).then(|| {
            div()
                .flex()
                .items_center()
                .gap(px(10.))
                .min_h(px(18.))
                .pt(px(5.))
                .child(track(&work.track, theme))
                .child(small().flex_none().max_w(px(110.)).truncate().child(work.project.clone()))
        });
        div()
            .id(work.key.clone())
            .flex()
            .gap(px(10.))
            .p(px(10.))
            .rounded(px(9.))
            .border_1()
            .border_color(if here { theme.line.into() } else { gpui::transparent_black() })
            .cursor_pointer()
            .map(|this| if here { this.bg(theme.panel).shadow_xs() } else { this.hover(move |style| style.bg(hover)) })
            .on_click(cx.listener(move |this, _, window, cx| {
                this.leave_shelf(window, cx);
                this.leave_composer(window, cx);
                this.send(Command::Open { key: key.clone() });
                cx.notify();
            }))
            .child(div().flex_none().pt(px(2.)).child(state(work.tone, &work.look, &work.icon, 16., theme)))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .gap(px(1.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).line_height(px(20.)).font_weight(FontWeight::SEMIBOLD).child(work.title.clone()))
                            .child(small().flex_none().child(work.when.clone())),
                    )
                    .child(small().truncate().text_color(if matches!(work.tone, Tone::User | Tone::Failed) { theme.tone_text(work.tone) } else { theme.muted }).child(work.detail.clone()))
                    .children(track),
            )
    }
}

/// 단계마다 세로로 쌓은 막대. 왼쪽부터 어디까지 갔는지 보인다.
fn track(stages: &[Vec<Tone>], theme: &Theme) -> AnyElement {
    let color = |tone: Tone| if matches!(tone, Tone::Pending | Tone::Removed) { theme.line_strong } else { theme.tone(tone) };
    div()
        .flex()
        .flex_1()
        .items_center()
        .min_w_0()
        .gap(px(4.))
        .children(stages.iter().map(|stage| {
            div()
                .flex()
                .flex_col()
                .flex_1()
                .max_w(px(20.))
                .gap(px(3.))
                .children(stage.iter().map(|tone| div().h(px(4.)).rounded(px(2.)).bg(color(*tone))))
        }))
        .into_any_element()
}
