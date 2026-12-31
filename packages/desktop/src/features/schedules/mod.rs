//! 예약: 요청을 맡길 때를 고르고, 예약 하나를 보고 멈추고 지운다. 때를 셈하고 지켜보다 맡기는 것은 백본(bridge/features/schedules)이 한다.

mod page;
mod picker;
pub mod wire;

use gpui::{Context, ScrollHandle, SharedString, Window};

use crate::{app::Desk, features::board::wire::Command as BoardCommand, screen::Screen, wire::Works};
use picker::Picker;
use wire::{Booked, Schedule, Timing};

/// 알림의 이름 앞에 붙여 작업의 열쇠와 가린다 (bridge/features/schedules/index.ts의 NOTICE).
const NOTICE: &str = "schedule/";

/// 앱을 닫거나 컴퓨터를 끄면 어떻게 되는지. 로그인할 때 백본이 뜨는 것은 macOS뿐이다(bridge/lib/at-login.ts).
pub fn promise() -> &'static str {
    if cfg!(target_os = "macos") {
        say!("Starts even when this app is closed. If the computer is asleep or off at that time, it runs once when it wakes or you log in.")
    } else {
        say!("Starts even when this app is closed. If the computer is asleep at that time, it runs once when it wakes. After a restart, it waits until you open this app.")
    }
}

#[derive(Default)]
pub struct State {
    /// 요청 창에서 고르는 때. 없으면 바로 맡긴다.
    picker: Option<Picker>,
    /// 예약을 고치는 동안 치워 둔, 쓰던 새 요청의 때
    aside: Option<Picker>,
    /// 때를 고르는 목록이 펼쳐져 있다.
    unfolded: bool,
    /// 요청 창에서 고치고 있는 예약
    editing: Option<SharedString>,
    /// 보고 있는 예약
    open: Option<SharedString>,
    /// 지울지 묻고 있다.
    removing: bool,
    scroll: ScrollHandle,
}

impl State {
    /// 고치고 있는 예약. 없으면 새 요청을 쓰는 중이다.
    pub fn editing(&self) -> Option<&SharedString> {
        self.editing.as_ref()
    }

    /// 바로 맡기지 않고 때를 골랐는가.
    pub fn timed(&self) -> bool {
        self.picker.is_some()
    }

    /// 요청 창의 때를 처음으로 돌린다.
    pub fn restart(&mut self) {
        (self.picker, self.unfolded) = (None, false);
    }

    /// 고치던 예약의 때를 버리고, 쓰던 새 요청의 때로 돌아온다. 그러지 않으면 나중에 할 일을 바로 시작하게 된다.
    pub fn end_edit(&mut self) {
        (self.picker, self.unfolded, self.editing) = (self.aside.take(), false, None);
    }
}

impl Desk {
    pub fn on_schedule(&self) -> bool {
        self.screens.now() == Screen::Schedule
    }

    fn scheduled<'a>(&self, works: &'a Works) -> Option<&'a Schedule> {
        let id = self.schedules.open.as_ref()?;
        works.booked.cards.iter().find(|schedule| schedule.id == *id)
    }

    pub fn open_schedule(&mut self, id: SharedString, window: &mut Window, cx: &mut Context<Self>) {
        self.show_work(window, cx);
        self.unpick(cx);
        self.schedules.open = Some(id);
        self.screens.show(Screen::Schedule);
        cx.notify();
    }

    pub fn leave_schedule(&mut self) {
        self.screens.leave(Screen::Schedule);
        (self.schedules.open, self.schedules.removing) = (None, false);
    }

    /// Esc
    pub fn dismiss_schedule(&mut self, cx: &mut Context<Self>) {
        if self.schedules.removing {
            self.schedules.removing = false;
        } else {
            self.leave_schedule();
        }
        cx.notify();
    }

    /// 보던 예약이 없어졌으면 그 화면을 닫는다. 한 번뿐인 때가 되어 일이 된 것이면 그 일을 연다.
    pub fn check_schedule(&mut self, works: &Works) {
        if self.schedules.open.is_none() || self.scheduled(works).is_some() {
            return;
        }
        let started = works.groups.iter().flat_map(|group| &group.works).find(|work| work.schedule == self.schedules.open);
        if let Some(work) = started.filter(|_| self.on_schedule()) {
            self.send(BoardCommand::Open { key: work.key.clone() });
        }
        self.leave_schedule();
    }

    /// 알림이 예약의 것이면 그 예약을 연다.
    pub fn open_notice(&mut self, key: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        self.board.lead();
        match key.strip_prefix(NOTICE) {
            Some(id) => self.open_schedule(id.to_string().into(), window, cx),
            None => self.open_work(key, window, cx),
        }
    }

    pub fn timing(&mut self, timing: Timing, cx: &mut Context<Self>) {
        if let Some(picker) = &mut self.schedules.picker {
            picker.timing = Some(timing);
            cx.notify();
        }
    }

    pub fn booked(&mut self, booked: Booked, window: &mut Window, cx: &mut Context<Self>) {
        if !booked.ok {
            return self.not_sent(booked.note, cx);
        }
        self.sent_away(window, cx);
        self.open_schedule(booked.id, window, cx);
    }
}
