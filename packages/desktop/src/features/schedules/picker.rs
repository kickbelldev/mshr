//! 요청 창에서 맡길 때를 고르는 목록. 고른 것을 읽고 다음 때를 셈하는 것은 다리(bridge/features/schedules/times.ts)가 한다.

use gpui::{Context, Div, Entity, FontWeight, SharedString, Subscription, Window, deferred, div, prelude::*, px};

use crate::{
    app::Desk,
    features::schedules::wire::{Command, Draft, Every, Timing},
    lib::{
        input::Input,
        parts::{BACK, CHEVRON, CLOCK, NEXT, chip, choice, icon, menu, menu_rule, plain},
        theme::Theme,
    },
    wire::Works,
};

pub(super) struct Picker {
    draft: Draft,
    time: Entity<Input>,
    /// 다리가 읽은 것. 답이 오기 전에는 없다.
    pub timing: Option<Timing>,
    _watch: Subscription,
}

impl Desk {
    /// 고른 때. 아직 때가 아니면 까닭을 돌려준다.
    pub fn chosen_time(&self) -> Option<Result<Draft, SharedString>> {
        let picker = self.schedules.picker.as_ref()?;
        Some(match &picker.timing {
            Some(timing) if !timing.ok => Err(timing.label.clone()),
            _ => Ok(picker.draft.clone()),
        })
    }

    /// 이 예약의 때를 고치기 시작한다.
    pub fn edit_time(&mut self, id: SharedString, draft: Draft, window: &mut Window, cx: &mut Context<Self>) {
        self.schedules.aside = self.schedules.picker.take();
        self.schedules.editing = Some(id);
        self.pick_time(draft, window, cx);
    }

    fn pick_time(&mut self, draft: Draft, window: &mut Window, cx: &mut Context<Self>) {
        let time = cx.new(|cx| Input::new("09:00", cx).line());
        time.update(cx, |input, cx| input.set_text(&draft.time, window, cx));
        let _watch = cx.observe(&time, |this, time, cx| {
            let written = SharedString::from(time.read(cx).text().to_string());
            this.redraft(|draft| draft.time = written, cx);
        });
        self.schedules.picker = Some(Picker { draft, time, timing: None, _watch });
        self.read_time();
        cx.notify();
    }

    fn read_time(&mut self) {
        if let Some(when) = self.schedules.picker.as_ref().map(|picker| picker.draft.clone()) {
            self.send(Command::Timing { when });
        }
    }

    /// 바뀐 것이 있을 때만 다시 읽게 한다.
    fn redraft(&mut self, change: impl FnOnce(&mut Draft), cx: &mut Context<Self>) {
        let Some(picker) = &mut self.schedules.picker else { return };
        let before = picker.draft.clone();
        change(&mut picker.draft);
        if picker.draft != before {
            self.read_time();
            cx.notify();
        }
    }

    fn repeat(&mut self, every: Option<Every>, window: &mut Window, cx: &mut Context<Self>) {
        match every {
            None => {
                self.schedules.picker = None;
                self.schedules.unfolded = false;
            }
            Some(every) if self.schedules.picker.is_some() => self.redraft(|draft| draft.every = every, cx),
            Some(every) => {
                // 오늘 아침은 대개 지났으므로 내일부터 고르게 한다.
                let days = &self.works.booked.calendar.days;
                let day = days.get(1).map(|day| day.day.clone()).unwrap_or_default();
                self.pick_time(Draft { every, day, days: vec![1, 2, 3, 4, 5], time: "09:00".into() }, window, cx);
            }
        }
        cx.notify();
    }

    /// 지금 할지 때를 정해 할지 고르는 단추.
    pub fn time_chip(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let label = match &self.schedules.picker {
            None => say!("Now").into(),
            Some(picker) => picker.timing.as_ref().filter(|timing| timing.ok).map_or(say!("Choose a time").into(), |timing| timing.label.clone()),
        };
        div()
            .relative()
            .child(
                chip("when", theme)
                    .max_w(px(240.))
                    .when(self.schedules.timed(), |this| this.font_weight(FontWeight::MEDIUM))
                    .child(icon(CLOCK, 16., 1.8, theme.muted))
                    .child(div().min_w_0().truncate().child(label))
                    .child(icon(CHEVRON, 14., 2., theme.muted))
                    .when(!self.schedules.unfolded, |this| {
                        this.on_click(cx.listener(|this, _, _, cx| {
                            this.schedules.unfolded = true;
                            cx.notify();
                        }))
                    }),
            )
            .when(self.schedules.unfolded, |this| this.child(deferred(self.time_menu(works, theme, cx))))
    }

    fn time_menu(&self, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let picker = self.schedules.picker.as_ref();
        let now = picker.map(|picker| picker.draft.every);
        // 고치는 예약은 때가 있어야 한다.
        let first = self.schedules.editing.is_none().then_some((None, say!("Now")));
        let kinds = first.into_iter().chain([(Some(Every::Once), say!("Once")), (Some(Every::Week), say!("On chosen days")), (Some(Every::Hour), say!("Every hour"))]);
        let detail = picker.map(|picker| {
            let row = || div().flex().items_center().gap(px(8.)).px(px(10.)).py(px(6.));
            let time = div()
                .w(px(92.))
                .h(px(30.))
                .flex()
                .items_center()
                .px(px(10.))
                .rounded(px(8.))
                .border_1()
                .border_color(theme.line_strong)
                .text_size(px(13.))
                .child(picker.time.clone());
            let choose = match picker.draft.every {
                Every::Once => Some(row().child(self.day_step(picker, works, theme, cx).flex_1()).child(time)),
                Every::Week => Some(div().child(row().gap(px(4.)).child(self.week(picker, works, theme, cx))).child(row().child(div().flex_1().text_size(px(13.)).text_color(theme.muted).child(say!("Time"))).child(time))),
                Every::Hour => None,
            };
            // 한 번뿐이면 단추에 적힌 것이 곧 다음 때다.
            let read = picker.timing.as_ref().filter(|timing| !timing.ok || picker.draft.every != Every::Once).map(|timing| {
                let (text, color) = if timing.ok { (timing.next.clone(), theme.muted) } else { (timing.label.clone(), theme.fail) };
                div().px(px(10.)).pt(px(4.)).pb(px(6.)).text_size(px(12.)).line_height(px(17.)).text_color(color).child(text)
            });
            div().child(menu_rule(theme)).children(choose).children(read)
        });
        // 단추가 오른쪽 끝에 있고 고를 때마다 너비가 바뀌므로 오른쪽에 맞춘다.
        menu("time-menu", theme)
            .absolute()
            .top(px(34.))
            .right(px(0.))
            .w(px(290.))
            .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                this.schedules.unfolded = false;
                cx.notify();
            }))
            .children(kinds.map(|(every, text)| choice(text, now == every, text, theme).on_click(cx.listener(move |this, _, window, cx| this.repeat(every, window, cx)))))
            .children(detail)
    }

    /// 하루씩 앞뒤로 옮기며 날을 고른다.
    fn day_step(&self, picker: &Picker, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        let days = &works.booked.calendar.days;
        // 지나간 날이 적힌 예약을 고치면 오늘부터 고른다.
        let at = days.iter().position(|day| day.day == picker.draft.day);
        let step = |id: &'static str, path: &str, to: Option<usize>, cx: &mut Context<Self>| {
            let day = to.and_then(|to| days.get(to)).map(|day| day.day.clone());
            let button = plain(id, path, theme).size(px(26.));
            match day {
                Some(day) => button.on_click(cx.listener(move |this, _, _, cx| this.redraft(|draft| draft.day = day.clone(), cx))),
                None => button.opacity(0.3).cursor_default(),
            }
        };
        div()
            .flex()
            .items_center()
            .child(step("day-before", BACK, at.and_then(|at| at.checked_sub(1)), cx))
            .child(div().flex_1().text_center().text_size(px(13.)).font_weight(FontWeight::MEDIUM).child(at.map_or("–".into(), |at| days[at].label.clone())))
            .child(step("day-after", NEXT, Some(at.map_or(0, |at| at + 1)), cx))
    }

    fn week(&self, picker: &Picker, works: &Works, theme: &Theme, cx: &mut Context<Self>) -> Div {
        div().flex().flex_1().justify_between().children(works.booked.calendar.week.iter().map(|weekday| {
            let (day, on) = (weekday.day, picker.draft.days.contains(&weekday.day));
            let hover = theme.muted;
            div()
                .id(("weekday", day as usize))
                .flex()
                .items_center()
                .justify_center()
                .h(px(30.))
                .min_w(px(34.))
                .px(px(4.))
                .rounded(px(8.))
                .border_1()
                .text_size(px(12.))
                .cursor_pointer()
                .map(|this| if on { this.bg(theme.ink).border_color(theme.ink).text_color(theme.panel) } else { this.border_color(theme.line_strong).hover(move |style| style.border_color(hover)) })
                .child(weekday.label.clone())
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.redraft(
                        |draft| match draft.days.iter().position(|one| *one == day) {
                            Some(at) => drop(draft.days.remove(at)),
                            None => draft.days.push(day),
                        },
                        cx,
                    );
                }))
        }))
    }
}
