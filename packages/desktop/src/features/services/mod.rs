//! 설정 화면의 "연결된 서비스": 에이전트마다 이어 둔 서비스(MCP)와 로그인. 더하고 빼는 것은 에이전트에서 한다.

pub mod wire;

use gpui::{AnyElement, Context, Div, FontWeight, SharedString, div, prelude::*, px};

use crate::{
    app::Desk,
    lib::{
        parts::{CHECK, PLUG, chip, icon, list, logo, pane_head, primary, scrolled, small},
        theme::Theme,
        wire::Tone,
    },
};
use wire::{Command, Group, Row};

const CARD: f32 = 680.;

#[derive(Default)]
pub struct State {
    /// 이 화면을 처음 열 때 묻기 시작한다. 그 전에는 비어 있다.
    groups: Vec<Group>,
}

impl State {
    /// 이어 둔 서비스의 수. 아직 모르면 None이다.
    pub fn count(&self) -> Option<usize> {
        let known = self.groups.iter().filter_map(|group| group.rows.as_ref()).collect::<Vec<_>>();
        (!known.is_empty()).then(|| known.iter().map(|rows| rows.len()).sum())
    }
}

impl Desk {
    pub fn found_services(&mut self, groups: Vec<Group>, cx: &mut Context<Self>) {
        self.services.groups = groups;
        cx.notify();
    }

    /// 에이전트에게 다시 묻는다. 묻는 동안에는 전에 안 것이 보인다.
    pub fn look_services(&mut self) {
        self.send(Command::Services);
    }

    pub fn services_pane(&self, theme: &Theme, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let asking = self.services.groups.iter().any(|group| group.asking);
        let head = pane_head(say!("Connected services"), None, say!("What your agents are already connected to"), theme).child(
            chip("look-services", theme).h(px(30.)).text_color(if asking { theme.faint } else { theme.muted }).child(say!("Refresh")).on_click(cx.listener(|this, _, _, _| this.look_services())),
        );
        let column = div()
            .flex()
            .flex_col()
            .w_full()
            .max_w(px(CARD))
            .gap(px(24.))
            .children(self.services.groups.iter().map(|group| self.services_of(group, theme, cx)))
            .child(small(theme).child(say!("Add a service in Claude Code or Codex and it shows up here. One that you added to a single folder does not.")));
        vec![head.into_any_element(), scrolled("services", column).into_any_element()]
    }

    fn services_of(&self, group: &Group, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let rows = group.rows.as_deref().unwrap_or_default();
        let title = div()
            .flex()
            .items_center()
            .gap(px(7.))
            .h(px(28.))
            .text_size(px(13.))
            .font_weight(FontWeight::SEMIBOLD)
            .child(logo(&group.logo, 15.))
            .child(group.label.clone())
            .when(!rows.is_empty(), |this| this.child(div().font_weight(FontWeight::NORMAL).text_color(theme.faint).child(rows.len().to_string())));
        div()
            .flex()
            .flex_col()
            .gap(px(6.))
            .child(title)
            .when(!group.note.is_empty(), |this| this.child(small(theme).child(group.note.clone())))
            .when(!rows.is_empty(), |this| this.child(list(theme).children(rows.iter().enumerate().map(|(index, row)| self.service(&group.agent, row, index, theme, cx)))))
    }

    fn service(&self, agent: &SharedString, row: &Row, index: usize, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let (agent, id) = (agent.clone(), row.id.clone());
        let key = SharedString::from(format!("{agent}/{id}"));
        let is_usable = !matches!(row.state, wire::State::Off | wire::State::Failed);
        let state = |text: &'static str| div().flex_none().text_size(px(12.5)).text_color(theme.muted).child(text);
        let aside: Option<AnyElement> = match row.state {
            wire::State::Connected => Some(div().flex().flex_none().items_center().gap(px(6.)).child(icon(CHECK, 14., 2.2, theme.tone(Tone::Done))).child(state(say!("Connected"))).into_any_element()),
            wire::State::Added => Some(state(say!("Added")).into_any_element()),
            wire::State::Login => Some(primary(key, true, theme).h(px(30.)).child(say!("Log in")).on_click(cx.listener(move |this, _, _, _| this.send(Command::Login { agent: agent.clone(), id: id.clone() }))).into_any_element()),
            wire::State::Waiting => Some(chip(key, theme).h(px(30.)).text_color(theme.muted).child(say!("Cancel")).on_click(cx.listener(move |this, _, _, _| this.send(Command::Unlogin { agent: agent.clone(), id: id.clone() }))).into_any_element()),
            wire::State::Failed | wire::State::Off => None,
        };
        div()
            .flex()
            .items_center()
            .gap(px(11.))
            .min_h(px(50.))
            .pl(px(16.))
            .pr(px(12.))
            .py(px(8.))
            .when(index > 0, |this| this.border_t_1().border_color(theme.line))
            .child(icon(PLUG, 16., 1.8, theme.muted))
            .child(
                div()
                    .flex()
                    .flex_1()
                    .min_w_0()
                    .items_center()
                    .gap(px(10.))
                    .child(div().flex_none().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).when(!is_usable, |this| this.text_color(theme.muted)).child(row.name.clone()))
                    .child(small(theme).flex_1().min_w_0().child(row.note.clone())),
            )
            .children(aside)
    }
}
