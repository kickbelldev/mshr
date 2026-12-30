//! 에이전트끼리 오간 말 한 마디와, 거기서 그 태스크로 가는 길. 대화 탭과 태스크의 판에서 쓴다.

use gpui::{AnyElement, ClickEvent, Context, Div, SharedString, Window, div, prelude::*, px};

use crate::{
    app::Desk,
    lib::{
        parts::{blocks, mark},
        theme::Theme,
        wire::{Party, Said},
    },
};

impl Desk {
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

    pub fn said(&self, id: String, said: &Said, theme: &Theme, cx: &mut Context<Self>) -> Div {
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
}
