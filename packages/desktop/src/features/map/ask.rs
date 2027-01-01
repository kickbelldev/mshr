//! 사용자가 답할 것 하나: 물음, 고를 것, 쓰는 칸, 보내기. 카드 안과 아래쪽 칸이 같이 쓴다.

use gpui::{AnyElement, App, ClickEvent, Context, Div, Entity, Focusable, FontWeight, SharedString, Window, deferred, div, prelude::*, px};

use crate::{
    app::Desk,
    features::map::wire::{Ask, AskKind, Command, Permit, ReplyKind, ToolUse},
    lib::{
        input::{Input, Submitted},
        parts::{CHEVRON, Hint, PLUG, blocks, button, icon, menu, menu_item, primary, row, u},
        theme::{MONO, Theme},
    },
    wire::Replied,
};

/// 물음마다 쓰던 답. 상세를 열거나 화면이 갱신돼도 남는다.
pub struct Draft {
    input: Entity<Input>,
    /// 승인하며 고른 안. 뒤의 작업이 읽는 값이라 쓰는 글과 따로 둔다.
    choice: Option<SharedString>,
    error: Option<SharedString>,
    sending: bool,
}

fn permits(ask: &Ask, r#as: Permit, cx: &Context<Desk>) -> impl Fn(&ClickEvent, &mut Window, &mut App) + 'static + use<> {
    let (key, desk) = (ask.key.clone(), cx.weak_entity());
    move |_, _, cx| {
        desk.update(cx, |this, cx| this.permit(&key, r#as, cx)).ok();
    }
}

impl Desk {
    /// 온 물음마다 답을 쓸 칸을 두고, 사라진 물음의 칸은 치운다.
    pub fn sync_drafts(&mut self, asks: &[Ask], window: &mut Window, cx: &mut Context<Self>) {
        for ask in asks {
            if !self.map.drafts.contains_key(&ask.key) {
                let draft = self.draft(ask, window, cx);
                self.map.drafts.insert(ask.key.clone(), draft);
            }
        }
        self.map.drafts.retain(|key, _| asks.iter().any(|ask| ask.key == *key));
    }

    /// 물음에 답을 쓰는 중인가.
    pub fn answering(&self, window: &Window, cx: &Context<Self>) -> bool {
        self.map.drafts.values().any(|draft| draft.input.focus_handle(cx).is_focused(window))
    }

    /// 보낸 답이 어떻게 되었나. 못 보냈으면 그 칸에 까닭을 적고 true를 돌려준다.
    pub fn answered(&mut self, replied: &Replied) -> bool {
        let Some(draft) = self.map.drafts.get_mut(&replied.key) else { return false };
        draft.sending = false;
        let failed = !replied.ok && !replied.closed;
        if failed {
            draft.error = Some(replied.note.clone());
        }
        failed
    }

    fn draft(&self, ask: &Ask, window: &mut Window, cx: &mut Context<Self>) -> Draft {
        let hint = match ask.kind {
            AskKind::Answer if ask.options.is_empty() => word!("Answer, or ask something back"),
            AskKind::Answer => word!("Or write your own answer"),
            AskKind::Approval => word!("Say what to change, if anything"),
            AskKind::Tool => word!("If you refuse, say why (optional)"),
        };
        let input = cx.new(|cx| Input::new(hint, cx));
        // 쓴 글에 따라 보내기 단추가 켜진다.
        cx.observe(&input, |_, _, cx| cx.notify()).detach();
        let (key, kind) = (ask.key.clone(), ask.kind);
        cx.subscribe_in(&input, window, move |this, _, _: &Submitted, window, cx| {
            if kind == AskKind::Answer {
                this.reply(&key, ReplyKind::Answer, window, cx);
            }
        })
        .detach();
        Draft { input, choice: None, error: None, sending: false }
    }

    /// 안 하나를 골랐다. 질문이면 그 글을 답장 칸에 쓰고, 승인 물음이면 골라만 둔다.
    fn take_option(&mut self, key: &SharedString, kind: AskKind, pick: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        match kind {
            AskKind::Answer => self.write(key, pick, window, cx),
            AskKind::Approval => {
                if let Some(draft) = self.map.drafts.get_mut(key) {
                    draft.choice = Some(pick.clone());
                    cx.notify();
                }
            }
            // 도구를 쓰겠다는 물음에는 고를 안이 없다.
            AskKind::Tool => {}
        }
    }

    fn write(&mut self, key: &SharedString, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(draft) = self.map.drafts.get(key) {
            draft.input.update(cx, |input, cx| {
                input.rewrite(text, window, cx);
                input.focus_handle(cx).focus(window, cx);
            });
        }
    }

    pub fn reply(&mut self, key: &SharedString, kind: ReplyKind, window: &mut Window, cx: &mut Context<Self>) {
        let Some(draft) = self.map.drafts.get_mut(key) else { return };
        let text = draft.input.read(cx).text().to_string();
        let missing = text.trim().is_empty();
        if draft.sending || (missing && kind == ReplyKind::Answer) {
            return;
        }
        if missing && kind == ReplyKind::Reject {
            // 거절한 이유는 다시 할 작업에 그대로 전해진다.
            draft.error = Some(say!("Say what to change.").into());
            draft.input.focus_handle(cx).focus(window, cx);
            return cx.notify();
        }
        draft.sending = true;
        draft.error = None;
        let choice = draft.choice.clone().filter(|_| kind == ReplyKind::Approve);
        self.send(Command::Reply { key: key.clone(), kind, text, choice });
        cx.notify();
    }

    fn permit(&mut self, key: &SharedString, r#as: Permit, cx: &mut Context<Self>) {
        self.map.granting = None;
        let Some(draft) = self.map.drafts.get_mut(key).filter(|draft| !draft.sending) else { return };
        draft.sending = true;
        draft.error = None;
        let text = if r#as == Permit::No { draft.input.read(cx).text().trim().to_string() } else { String::new() };
        self.send(Command::Permit { key: key.clone(), r#as, text });
        cx.notify();
    }

    pub fn ask(&self, ask: &Ask, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let long = |id: &str, body: Div| div().id(SharedString::from(format!("{}/{id}", ask.key))).max_h(u(170.)).overflow_y_scroll().child(body);
        let body = div()
            .flex()
            .flex_col()
            .gap(u(10.))
            .text_size(u(13.))
            .line_height(u(19.5))
            .child(long("question", blocks(format!("{}/question", ask.key), &ask.question, theme)).text_size(u(14.)).line_height(u(20.)).font_weight(FontWeight::SEMIBOLD))
            .children(ask.tool.as_ref().map(|tool| self.tool(ask, tool, theme)))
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
        let Some(draft) = self.map.drafts.get(&ask.key) else { return body };
        let empty = draft.input.read(cx).text().trim().is_empty();
        body.when(!ask.options.is_empty(), |this| this.child(self.options(ask, draft, theme, cx))).child(draft.input.clone()).child(self.answers(ask, draft, empty, theme, cx))
    }

    /// 쓰려는 도구와, 거기에 넘길 것 그대로.
    fn tool(&self, ask: &Ask, tool: &ToolUse, theme: &Theme) -> Div {
        let code = || div().font_family(MONO).text_size(u(12.)).text_color(theme.muted);
        let given = (!tool.given.is_empty()).then(|| {
            div()
                .id(SharedString::from(format!("{}/given", ask.key)))
                .max_h(u(200.))
                .overflow_y_scroll()
                .flex()
                .flex_col()
                .gap(u(4.))
                .px(u(12.))
                .py(u(9.))
                .rounded(u(9.))
                .bg(theme.sunken)
                .children(tool.given.iter().map(|given| div().flex().flex_none().gap(u(10.)).child(code().flex_none().w(u(72.)).child(given.name.clone())).child(div().flex_1().min_w_0().child(given.value.clone()))))
        });
        div()
            .flex()
            .flex_col()
            .gap(u(10.))
            .child(div().flex().items_center().gap(u(7.)).child(icon(PLUG, 15., 1.9, theme.muted)).child(div().flex_none().text_color(theme.muted).child(tool.service.clone())).child(code().flex_1().min_w_0().truncate().child(tool.name.clone())))
            .children(given)
    }

    /// 이번만 허락하는 단추와, 계속 허락하는 길을 펼치는 화살표.
    fn grant(&self, ask: &Ask, tool: &ToolUse, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let id = |label: &str| SharedString::from(format!("{}/{label}", ask.key));
        let open = self.map.granting.as_ref() == Some(&ask.key);
        let more = primary(id("more"), true, theme).rounded_l(px(0.)).px(u(0.)).min_w(u(30.)).child(icon(CHEVRON, 15., 2.2, theme.panel)).tooltip(|_, cx| Hint::view(say!("Keep allowing it"), cx)).when(!open, |this| {
            let key = ask.key.clone();
            this.on_click(cx.listener(move |this, _, _, cx| {
                this.map.granting = Some(key.clone());
                cx.notify();
            }))
        });
        let once = primary(id("once"), true, theme).rounded_r(px(0.)).child(say!("Allow once")).on_click(permits(ask, Permit::Once, cx));
        div().relative().flex().flex_none().gap(px(1.)).child(once).child(more).when(open, |this| {
            let row = |r#as: Permit, text: &'static str, note: &'static str, cx: &mut Context<Self>| {
                menu_item(id(text), theme)
                    .flex_col()
                    .items_start()
                    .gap(px(1.))
                    .line_height(px(19.))
                    .child(text)
                    .child(div().text_size(px(12.)).line_height(px(17.)).text_color(theme.muted).child(note))
                    .on_click(permits(ask, r#as, cx))
            };
            let work = row(Permit::Work, say!("Always allow in this work"), say!("Other work asks again"), cx);
            let project = tool.lasting.then(|| row(Permit::Project, say!("Always allow in this project"), say!("You can take it back in the project settings"), cx));
            let close = cx.listener(|this, _, _, cx| {
                this.map.granting = None;
                cx.notify();
            });
            this.child(deferred(menu(id("grants"), theme).absolute().bottom(u(36.)).right(px(0.)).on_mouse_down_out(close).child(work).children(project)).with_priority(1))
        })
    }

    fn options(&self, ask: &Ask, draft: &Draft, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let written = draft.input.read(cx).text().to_string();
        div().flex().flex_col().children(ask.options.iter().enumerate().map(|(i, option)| {
            let on = match ask.kind {
                AskKind::Answer => *written == *option.pick,
                AskKind::Approval => draft.choice.as_ref() == Some(&option.pick),
                AskKind::Tool => false,
            };
            let (key, kind, pick) = (ask.key.clone(), ask.kind, option.pick.clone());
            div()
                .id(SharedString::from(format!("{}/option/{i}", ask.key)))
                .flex()
                .gap(u(10.))
                .py(u(8.))
                .border_t_1()
                .border_color(theme.line)
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, window, cx| this.take_option(&key, kind, &pick, window, cx)))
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
            AskKind::Approval => {
                let ready = ask.options.is_empty() || draft.choice.is_some();
                line.child(button(id("reject"), theme).child(say!("Reject")).on_click(reply(ReplyKind::Reject)))
                    .child(primary(id("approve"), ready, theme).child(say!("Approve")).when(ready, |this| this.on_click(reply(ReplyKind::Approve))))
            }
            AskKind::Tool => line
                .child(button(id("refuse"), theme).child(say!("Refuse")).on_click(permits(ask, Permit::No, cx)))
                .children(ask.tool.as_ref().map(|tool| self.grant(ask, tool, theme, cx))),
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
