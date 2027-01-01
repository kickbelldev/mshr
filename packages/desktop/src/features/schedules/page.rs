//! 예약 하나의 화면: 무엇을 언제 맡기는지와, 그동안 맡긴 일. 왼쪽 목록의 한 줄도 여기서 그린다.

use gpui::{AnyElement, Context, Div, FontWeight, SharedString, Stateful, Window, div, prelude::*, px};

use crate::{
    app::Desk,
    features::{schedules::wire::{Command, Schedule}, settings::wire::Way},
    lib::{
        parts::{CLOCK, FILE, FOLDER, PENCIL, PROJECT, TOP, TRASH, Hint, button, heading, icon, list, logo, over, plain, scrolled, sheet, small},
        pick,
        theme::{Theme, mix},
    },
    titlebar,
    wire::Works,
};

const CARD: f32 = 680.;

/// 예약이 지금 어떤지 한 줄로. 참이면 사용자가 볼 문제다.
fn state_of(schedule: &Schedule) -> (SharedString, bool) {
    match &schedule.why {
        Some(why) => (say!("Could not start: {why}", why = why).into(), true),
        None if schedule.waits => (say!("Waiting for the last run to finish").into(), false),
        None if !schedule.on => (say!("Paused").into(), false),
        None => (schedule.when.clone(), false),
    }
}

impl Desk {
    /// 왼쪽 목록에서, 그 프로젝트의 일 위에 놓는다.
    pub fn schedule_row(&self, schedule: &Schedule, theme: &Theme, cx: &mut Context<Self>) -> Stateful<Div> {
        let here = self.on_schedule() && self.schedules.open.as_ref() == Some(&schedule.id);
        let hover = mix(theme.ink, 0.04, theme.side);
        let (state, broken) = state_of(schedule);
        let id = schedule.id.clone();
        div()
            .id(SharedString::from(format!("schedule/{id}")))
            .flex()
            .gap(px(10.))
            .px(px(10.))
            .py(px(8.))
            .rounded(px(9.))
            .cursor_pointer()
            .map(|this| if here { this.bg(theme.tint(0.075, theme.side)) } else { this.hover(move |style| style.bg(hover)) })
            .on_click(cx.listener(move |this, _, window, cx| this.open_schedule(id.clone(), window, cx)))
            .child(div().flex_none().pt(px(2.)).child(icon(CLOCK, 16., 1.8, if broken { theme.fail } else if schedule.on { theme.muted } else { theme.edge })))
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
                            .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).line_height(px(19.)).font_weight(if here { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM }).when(!schedule.on, |this| this.text_color(theme.muted)).child(schedule.title.clone()))
                            .child(div().flex_none().text_size(px(11.5)).line_height(px(17.)).text_color(theme.faint).child(schedule.short.clone())),
                    )
                    .child(div().truncate().text_size(px(12.)).line_height(px(17.)).text_color(if broken { theme.fail } else { theme.muted }).child(state)),
            )
    }

    pub fn schedule_page(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Option<AnyElement> {
        let schedule = self.scheduled(works)?;
        let id = || schedule.id.clone();
        let (pause, run, edit) = (id(), id(), schedule.clone());
        let on = schedule.on;
        // 지나간 때는 다시 켤 것이 아니라 새로 골라야 한다.
        let passed = !on && schedule.draft.every == super::wire::Every::Once;
        let head = titlebar::grip(div().flex().flex_none().items_center().gap(px(8.)).h(px(TOP)).pl(px(24.)).pr(px(14.)), cx)
            .child(icon(CLOCK, 17., 1.8, theme.muted))
            .child(div().flex_1().min_w_0().truncate().text_size(px(14.5)).font_weight(FontWeight::SEMIBOLD).child(schedule.title.clone()))
            .child(plain("unbook", TRASH, theme).block_mouse_except_scroll().tooltip(|_, cx| Hint::view(say!("Delete schedule"), cx)).on_click(cx.listener(|this, _, _, cx| {
                this.schedules.removing = true;
                cx.notify();
            })))
            .child(plain("rebook", PENCIL, theme).block_mouse_except_scroll().tooltip(|_, cx| Hint::view(say!("Edit"), cx)).on_click(cx.listener(move |this, _, window, cx| this.edit_schedule(&edit, window, cx))))
            .when(!passed, |this| this.child(button("pause", theme).block_mouse_except_scroll().child(if on { say!("Pause") } else { say!("Resume") }).on_click(cx.listener(move |this, _, _, _| this.send(Command::Pause { id: pause.clone(), on })))))
            .child(button("run-now", theme).block_mouse_except_scroll().child(say!("Run now")).on_click(cx.listener(move |this, _, _, _| this.send(Command::Run { id: run.clone() }))));

        let (state, broken) = state_of(schedule);
        let under: Option<SharedString> = if broken || schedule.waits || !on { Some(state) } else if schedule.next.is_empty() || schedule.next == schedule.when { None } else { Some(say!("Next: {time}", time = schedule.next).into()) };
        let when = div()
            .flex()
            .flex_col()
            .gap(px(2.))
            .child(div().text_size(px(19.)).line_height(px(27.)).font_weight(FontWeight::SEMIBOLD).child(schedule.when.clone()))
            .children(under.map(|text| small(theme).text_size(px(13.)).when(broken, |this| this.text_color(theme.fail)).child(text)));
        let text = pick::text(SharedString::from(format!("schedule/{}", schedule.id)), schedule.text.clone());
        let request = div().px(px(18.)).py(px(15.)).text_size(px(14.)).line_height(px(22.)).child(pick::area("schedule", self.schedules.scroll.clone(), &self.focus, div().child(text)));

        let fact = |sign: AnyElement, text: SharedString| div().flex().min_w_0().items_center().gap(px(6.)).child(sign).child(div().min_w_0().truncate().child(text));
        let sign = |path: &str| icon(path, 14., 1.8, theme.faint).into_any_element();
        let project = works.projects.iter().find(|project| project.id == schedule.project);
        let doer = works.agents.iter().find(|agent| agent.name == schedule.agent);
        let model = doer.and_then(|agent| agent.models.iter().find(|model| Some(&model.id) == schedule.model.as_ref())).map(|model| model.label.clone()).or(schedule.model.clone());
        let folders = schedule.folders.iter().map(|folder| folder.label.as_ref()).collect::<Vec<_>>().join(", ");
        let options = [(schedule.apart == Way::On, say!("Uses a worktree")), (schedule.apart == Way::Auto && !schedule.folders.is_empty(), say!("Agent decides on a worktree")), (schedule.review, say!("Shows the plan first")), (schedule.web, say!("Looks things up on the web"))];
        let facts = div()
            .flex()
            .flex_wrap()
            .gap_x(px(16.))
            .gap_y(px(6.))
            .px(px(18.))
            .py(px(11.))
            .border_t_1()
            .border_color(theme.line)
            .text_size(px(12.5))
            .text_color(theme.muted)
            .children(project.map(|project| fact(sign(PROJECT), project.name.clone())))
            .child(fact(sign(FOLDER), if folders.is_empty() { say!("No folder").into() } else { folders.into() }))
            .children(doer.map(|agent| fact(logo(&agent.logo, 14.).into_any_element(), model.map_or(agent.label.clone(), |model| format!("{} {model}", agent.label).into()))))
            .children(schedule.files.iter().map(|file| fact(sign(FILE), file.name.clone())))
            .children(options.into_iter().filter(|(on, _)| *on).map(|(_, text)| div().child(text)))
            .children(schedule.limit.map(|limit| div().child(say!("Cost limit {limit}", limit = format!("${limit}")))))
            .children((!schedule.skills.is_empty()).then(|| div().child(say!("Skills: {names}", names = schedule.skills.join(", ")))));

        let runs = works.runs.iter().filter(|work| work.schedule.as_ref() == Some(&schedule.id)).map(|work| self.work(work, works, false, theme, cx)).collect::<Vec<_>>();
        let past = div()
            .flex()
            .flex_col()
            .gap(px(6.))
            .child(heading(say!("Past runs"), (!runs.is_empty()).then_some(runs.len()), theme).px(px(2.)))
            .child(if runs.is_empty() { small(theme).px(px(2.)).child(say!("Nothing has run yet.")) } else { list(theme).p(px(6.)).children(runs) });
        let column = div()
            .flex()
            .flex_col()
            .w_full()
            .max_w(px(CARD))
            .gap(px(22.))
            .child(when)
            .child(list(theme).child(request).child(facts))
            .child(past)
            .child(small(theme).px(px(2.)).text_color(theme.faint).child(super::promise()));
        Some(div().flex().flex_col().flex_1().min_h_0().child(head).child(scrolled("schedule", column)).into_any_element())
    }

    pub fn unbook_sheet(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Option<impl IntoElement> {
        let schedule = self.scheduled(works).filter(|_| self.schedules.removing)?;
        let id = schedule.id.clone();
        let close = |this: &mut Self, _: &mut Window, cx: &mut Context<Self>| {
            this.schedules.removing = false;
            cx.notify();
        };
        let buttons = div()
            .flex()
            .justify_end()
            .gap(px(8.))
            .pt(px(8.))
            .child(button("cancel", theme).child(say!("Cancel")).on_click(cx.listener(move |this, _, window, cx| close(this, window, cx))))
            .child(button("erase", theme).border_color(theme.fail).text_color(theme.fail).child(say!("Delete")).on_click(cx.listener(move |this, _, _, cx| {
                this.send(Command::Unbook { id: id.clone() });
                this.leave_schedule();
                cx.notify();
            })));
        Some(over(
            sheet("unbooking", 420., theme)
                .on_mouse_down_out(cx.listener(move |this, _, window, cx| close(this, window, cx)))
                .child(div().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).child(say!("Delete this schedule?")))
                .child(div().text_size(px(13.)).text_color(theme.muted).child(say!("It will not run again. The work it already started stays in the list.")))
                .child(buttons),
        ))
    }
}
