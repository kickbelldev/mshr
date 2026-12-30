//! 결과 탭: 만든 글과 표와 그림, 바뀐 코드의 전과 후, 거기에 단 말.

mod code;
mod diff;
mod notes;
mod page;
pub mod wire;

use std::sync::Arc;

use gpui::{Context, SharedString};

use crate::{app::Desk, lib::wire::Page, reader::Seen};
use diff::Look;
use wire::{Changed, Changes};

#[derive(Default)]
pub struct State {
    /// 보고 있는 일이 바꾼 것. 없으면 결과 탭도 없다.
    changes: Option<Changes>,
    look: Look,
}

impl State {
    pub fn changes(&self) -> Option<&Changes> {
        self.changes.as_ref()
    }

    pub fn files(&self) -> impl Iterator<Item = &Changed> {
        self.changes.iter().flat_map(|changes| &changes.files)
    }

    /// 결과에서 읽고 있는 것. 코드를 보고 있으면 비어 있다.
    pub fn seen(&self) -> &Seen {
        &self.look.seen
    }

    pub fn seen_mut(&mut self) -> &mut Seen {
        &mut self.look.seen
    }

    /// 이 일의 결과를 본다. 코드에 단 말은 일마다 따로 둔다.
    pub fn open(&mut self, work: SharedString) {
        self.look.work = work;
    }

    /// 고른 코드.
    pub fn picked(&self) -> Option<String> {
        self.look.picked(self.changes.as_ref()?)
    }

    pub fn unpick(&self) {
        self.look.unpick();
    }

    /// 태스크를 고르는 목록을 접는다.
    pub fn fold(&mut self) -> bool {
        std::mem::take(&mut self.look.choosing)
    }
}

impl Desk {
    pub fn put_page(&mut self, page: Arc<Page>, cx: &mut Context<Self>) {
        self.results.look.seen.put(page);
        cx.notify();
    }
}
