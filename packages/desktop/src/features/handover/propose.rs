//! 풀 리퀘스트로 올리기 전에 제목과 내용을 보이고 고치게 하는 창. 여기서 누르기 전에는 아무것도 올리지 않는다.

use gpui::{Context, Entity, Focusable as _, FontWeight, SharedString, Window, div, prelude::*, px};

use crate::{
    app::Desk,
    features::handover::wire::{Command, Proposal},
    lib::{
        input::Input,
        parts::{button, check, over, primary, sheet},
        theme::Theme,
    },
    wire::Replied,
};

/// 올리는 일의 결과에 붙는 열쇠 (bridge/main.ts의 replied).
pub const KEY: &str = "proposal";

pub struct Proposing {
    key: SharedString,
    about: SharedString,
    notes: Vec<SharedString>,
    title: Entity<Input>,
    body: Entity<Input>,
    draft: bool,
    sending: bool,
    error: Option<SharedString>,
}

impl Desk {
    /// 올릴 저장소와 브랜치를 알아보는 데 잠깐 걸린다.
    pub fn propose(&mut self, cx: &mut Context<Self>) {
        self.handover.unfolded = None;
        self.handover.applying = Some(word!("Checking GitHub…"));
        self.send(Command::Propose);
        cx.notify();
    }

    pub fn proposed(&mut self, proposal: Proposal, window: &mut Window, cx: &mut Context<Self>) {
        self.handover.applying = None;
        let Proposal { key, about, title, body, notes } = proposal;
        // 그새 다른 일로 옮겨 갔다.
        if self.request().is_none_or(|request| request.key != key) {
            return cx.notify();
        }
        let title_input = cx.new(|cx| Input::new(word!("Title"), cx).short());
        let body_input = cx.new(|cx| Input::new(word!("What changed and why"), cx).tall());
        for (input, text) in [(&title_input, &title), (&body_input, &body)] {
            input.update(cx, |input, cx| input.set_text(text, window, cx));
            cx.observe(input, |_, _, cx| cx.notify()).detach();
        }
        title_input.focus_handle(cx).focus(window, cx);
        self.handover.proposing = Some(Proposing { key, about, notes, title: title_input, body: body_input, draft: false, sending: false, error: None });
        cx.notify();
    }

    /// 올리는 중에는 닫지 않는다. 닫았으면 참.
    pub fn leave_proposal(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let left = self.handover.proposing.take_if(|proposing| !proposing.sending).is_some();
        if left {
            self.focus.focus(window, cx);
            cx.notify();
        }
        left || self.handover.proposing.is_some()
    }

    fn publish(&mut self, cx: &mut Context<Self>) {
        let Some(proposing) = self.handover.proposing.as_mut().filter(|proposing| !proposing.sending) else { return };
        let title = proposing.title.read(cx).text().trim().to_string();
        if title.is_empty() {
            return;
        }
        proposing.sending = true;
        proposing.error = None;
        let command = Command::Publish { key: proposing.key.clone(), title, body: proposing.body.read(cx).text().trim().to_string(), draft: proposing.draft };
        self.send(command);
        cx.notify();
    }

    /// 올렸으면 창을 닫고, 못 올렸으면 까닭을 창에 적는다. 창에 적었으면 참.
    pub fn published(&mut self, replied: &Replied) -> bool {
        match &mut self.handover.proposing {
            Some(proposing) if !replied.ok => {
                proposing.sending = false;
                proposing.error = Some(replied.note.clone());
                true
            }
            _ => {
                self.handover.proposing = None;
                false
            }
        }
    }

    pub fn proposal_sheet(&self, proposing: &Proposing, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let ready = !proposing.sending && !proposing.title.read(cx).text().trim().is_empty();
        let small = || div().text_size(px(12.5)).line_height(px(18.));
        let draft = div()
            .id("draft")
            .flex()
            .flex_1()
            .items_center()
            .gap(px(9.))
            .cursor_pointer()
            .text_size(px(13.))
            .child(check(proposing.draft, theme))
            .child(say!("As a draft"))
            .on_click(cx.listener(|this, _, _, cx| {
                if let Some(proposing) = &mut this.handover.proposing {
                    proposing.draft = !proposing.draft;
                }
                cx.notify();
            }));
        let publish = primary("publish", ready, theme)
            .child(if proposing.sending { say!("Sending to GitHub…") } else { say!("Open pull request") })
            .when(ready, |this| this.on_click(cx.listener(|this, _, _, cx| this.publish(cx))));
        let card = sheet("proposal", 560., theme)
            .child(div().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).child(say!("Make a pull request")))
            .children(proposing.about.lines().map(|line| small().text_color(theme.muted).child(line.to_string())))
            .child(div().pt(px(6.)).child(proposing.title.clone()))
            .child(proposing.body.clone())
            .children(proposing.notes.iter().map(|note| small().text_color(theme.muted).child(note.clone())))
            .children(proposing.error.clone().map(|error| small().text_color(theme.fail).child(error)))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .pt(px(8.))
                    .child(draft)
                    .child(button("cancel", theme).child(say!("Cancel")).on_click(cx.listener(|this, _, window, cx| {
                        this.leave_proposal(window, cx);
                    })))
                    .child(publish),
            );
        over(card)
    }
}
