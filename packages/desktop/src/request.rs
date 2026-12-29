//! 앱에서 맡긴 요청과 그 일을 이끄는 에이전트. 계획이 생기기 전에는 화면 가운데에, 그 뒤에는 그래프 옆 칸에 보인다.

use gpui::{Context, Div, FontWeight, SharedString, Window, div, prelude::*, px};

use crate::{
    app::Desk,
    input::{Input, Submitted},
    parts::{blocks, button, mark, status},
    scene::{Command, LeadAction, Request, Row},
    theme::{Theme, mix},
};

impl Desk {
    pub fn request_page(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .id("request")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .border_t_1()
            .border_color(theme.line)
            .flex()
            .flex_col()
            .items_center()
            .px(px(32.))
            .child(self.request(request, theme, cx).w_full().max_w(px(640.)).py(px(32.)).text_size(px(14.)).line_height(px(21.)))
    }

    pub fn request(&self, request: &Request, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let (tile, color) = theme.tile(request.tone, &request.look);
        let row = Row { look: request.look.clone(), icon: request.icon.clone(), tone: request.tone, ..Default::default() };
        div()
            .flex()
            .flex_col()
            .gap(px(12.))
            .children(request.talk.iter().enumerate().map(|(i, talk)| {
                let failed = request.failed && !talk.mine && i + 1 == request.talk.len();
                blocks(format!("talk/{i}"), &talk.text, theme)
                    .when(talk.mine, |this| this.px(px(12.)).py(px(10.)).rounded(px(10.)).bg(theme.sunken))
                    .when(failed, |this| this.p(px(10.)).rounded(px(8.)).bg(mix(theme.fail, 0.09, theme.panel)))
            }))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .child(div().flex().flex_none().items_center().justify_center().size(px(28.)).rounded(px(8.)).bg(tile).child(status(&row, 16., color)))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .flex_1()
                            .min_w_0()
                            .child(div().flex().items_center().gap(px(6.)).font_weight(FontWeight::SEMIBOLD).child(mark(&request.agent, 14., theme)).child(div().min_w_0().truncate().child(request.line.clone())))
                            .children(request.doing.clone().map(|doing| div().truncate().text_size(px(11.5)).text_color(theme.muted).font_family(crate::theme::MONO).child(doing))),
                    )
                    .children(request.action.map(|action| {
                        let (label, command) = match action {
                            LeadAction::Stop => ("Stop", Command::Stop),
                            LeadAction::Resume => ("Continue", Command::Resume),
                        };
                        button("lead", theme).child(label).on_click(cx.listener(move |this, _, _, _| this.send(command.clone())))
                    })),
            )
            .children(self.chats.get(&request.key).map(|input| {
                let empty = input.read(cx).text().trim().is_empty();
                let key = request.key.clone();
                div().flex().flex_col().items_end().gap(px(8.)).child(input.clone()).when(!empty, |this| {
                    let later = request.action == Some(LeadAction::Stop);
                    this.child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .when(later, |this| this.child(div().text_size(px(12.)).text_color(theme.muted).child("Sent when this turn ends")))
                            .child(
                                button("say", theme)
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .bg(theme.ink)
                                    .border_color(theme.ink)
                                    .text_color(theme.panel)
                                    .child("Send")
                                    .on_click(cx.listener(move |this, _, window, cx| this.say(&key, window, cx))),
                            ),
                    )
                })
            }))
    }

    /// 일마다 리드에게 쓰던 말을 따로 둔다.
    pub fn open_chat(&mut self, key: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        if self.chats.contains_key(key) {
            return;
        }
        let input = cx.new(|cx| Input::new("Ask for a change, or add something", cx));
        cx.observe(&input, |_, _, cx| cx.notify()).detach();
        let name = key.clone();
        cx.subscribe_in(&input, window, move |this, _, _: &Submitted, window, cx| this.say(&name, window, cx)).detach();
        self.chats.insert(key.clone(), input);
    }

    fn say(&mut self, key: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        let Some(input) = self.chats.get(key).cloned() else { return };
        let text = input.read(cx).text().trim().to_string();
        if !text.is_empty() {
            self.send(Command::Say { text });
            input.update(cx, |input, cx| input.set_text("", window, cx));
        }
    }
}
