//! 왼쪽의 작업 목록: 일을 찾고, 열고, 이름을 바꾸고, 치우고, 옮긴다. 사용자를 부를 일을 알리는 것도 여기서 한다.

mod list;
pub mod wire;

use gpui::{Context, SharedString, SystemNotification, Window, prelude::*};

use crate::{app::Desk, lib::theme::Theme, wire::Works};
use list::{Finding, Moving, Renaming};
use wire::{Command, Moved, News, Notice, Work};

pub use list::WIDTH;

#[derive(Default)]
pub struct State {
    /// 한 작업에서 연 목록
    menu: Option<Moving>,
    /// 목록에서 찾는 중이다.
    finding: Option<Finding>,
    renaming: Option<Renaming>,
    /// 지울지 묻고 있는 일
    erasing: Option<Work>,
    moved: Option<Moved>,
    /// 목록을 한 번이라도 받았는가. 맡긴 일이 하나도 없으면 요청 화면부터 연다.
    listed: bool,
}

impl State {
    pub fn listed(&self) -> bool {
        self.listed
    }

    pub fn close_menu(&mut self) {
        self.menu = None;
    }
}

impl Desk {
    pub fn list(&mut self, works: Works, window: &mut Window, cx: &mut Context<Self>) {
        // 보던 일을 지웠고 남은 일이 없을 때도 요청 화면을 연다.
        let nothing = |works: &Works| works.at.trim_matches('\0').is_empty();
        // 알림을 눌러 예약부터 열었으면 그대로 둔다.
        if nothing(&works) && (!self.board.listed && !self.on_schedule() || !nothing(&self.works)) {
            self.compose(window, cx);
        }
        // 보던 프로젝트를 지웠다.
        if self.binder_in(&self.works) && !self.binder_in(&works) {
            self.leave_binder();
        }
        self.check_schedule(&works);
        self.board.listed = true;
        self.works = works.into();
        cx.notify();
    }

    /// key: 목록의 한 줄 (Work의 key).
    pub fn open_work(&mut self, key: &SharedString, window: &mut Window, cx: &mut Context<Self>) {
        self.show_work(window, cx);
        self.send(Command::Open { key: key.clone() });
        cx.dismiss_system_notification(key).detach();
        cx.notify();
    }

    /// 사용자를 부를 일을 알린다. 지금 보고 있는 일은 화면이 말한다.
    pub fn tell(&mut self, news: News, window: &Window, cx: &mut Context<Self>) {
        let watched = (window.is_window_active() && self.on_work()).then(|| self.works.at.clone());
        for Notice { key, title, body } in news.show {
            if watched.as_ref() != Some(&key) {
                cx.show_system_notification(SystemNotification { tag: key, title, body, actions: vec![] });
            }
        }
        for key in news.gone {
            cx.dismiss_system_notification(&key).detach();
        }
    }

    pub fn moved(&mut self, moved: Option<Moved>, cx: &mut Context<Self>) {
        self.board.moved = moved;
        cx.notify();
    }

    /// Esc: 열어 둔 목록이나 지울지 묻는 것을 닫는다.
    pub fn dismiss_board(&mut self) -> bool {
        self.board.menu.take().is_some() || self.board.erasing.take().is_some()
    }

    /// Esc: 고치던 이름이나 찾던 말을 그만둔다.
    pub fn dismiss_writing(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.board.renaming.is_some() {
            self.leave_name(false, window, cx);
        } else if self.board.finding.is_some() {
            self.leave_find(window, cx);
        } else {
            return false;
        }
        true
    }

    /// 창 위에 뜨는 것: 한 작업에서 연 목록과, 지울지 묻는 판.
    pub fn board_over(&self, theme: &Theme, cx: &mut Context<Self>) -> Vec<gpui::AnyElement> {
        let menu = self.board.menu.as_ref().map(|menu| self.moving(menu, &self.works, theme, cx).into_any_element());
        let erasing = self.board.erasing.as_ref().map(|work| self.erase_sheet(work, theme, cx).into_any_element());
        menu.into_iter().chain(erasing).collect()
    }
}
