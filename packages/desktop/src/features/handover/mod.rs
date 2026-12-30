//! 끝난 일을 사용자에게 넘기기: 폴더에 넣기, 저장하기, 다른 앱에서 열기, 풀 리퀘스트로 올리기.

mod apply;
mod open;
mod propose;
pub mod wire;

use gpui::{Context, SharedString, Window, prelude::*};

use crate::{app::Desk, lib::theme::Theme, wire::Replied};
use open::Unfolded;
use propose::Proposing;

#[derive(Default)]
pub struct State {
    /// 따로 고친 것을 넣는 중이다. 그동안 단추에 적을 말(word!).
    applying: Option<&'static str>,
    /// 위쪽 단추에서 펼친 목록
    unfolded: Option<Unfolded>,
    /// 고친 폴더를 마지막으로 연 앱
    opener: Option<SharedString>,
    proposing: Option<Proposing>,
}

impl State {
    pub fn new(opener: Option<SharedString>) -> Self {
        Self { opener, ..Self::default() }
    }

    pub fn opener(&self) -> Option<&SharedString> {
        self.opener.as_ref()
    }

    /// 펼친 목록을 접는다.
    pub fn fold(&mut self) -> bool {
        self.unfolded.take().is_some()
    }
}

impl Desk {
    /// 단추로 시킨 일이 끝났다. 풀 리퀘스트를 쓰는 판이 그 결과를 보이면 true다.
    pub fn handed_over(&mut self, replied: &Replied) -> bool {
        // 물음에 대한 답이 아니면 단추로 시킨 일이 끝난 것이다.
        if replied.key.is_empty() {
            self.handover.applying = None;
        }
        replied.key == propose::KEY && self.published(replied)
    }

    /// Esc: 펼친 목록이나 풀 리퀘스트를 쓰는 판을 닫는다.
    pub fn dismiss_handover(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        self.handover.fold() || self.leave_proposal(window, cx)
    }

    /// 창 위에 뜨는, 풀 리퀘스트를 쓰는 판.
    pub fn handover_over(&self, theme: &Theme, cx: &mut Context<Self>) -> Option<gpui::AnyElement> {
        self.handover.proposing.as_ref().map(|proposing| self.proposal_sheet(proposing, theme, cx).into_any_element())
    }
}
