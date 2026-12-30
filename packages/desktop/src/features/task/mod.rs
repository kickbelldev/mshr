//! 고른 태스크의 판: 무엇을 했고 무엇을 하고 있는지.

mod panel;
pub mod wire;

use panel::Sight;
use wire::TaskNow;

pub use panel::WIDTH;

#[derive(Default)]
pub struct State {
    /// 고른 태스크가 하고 있는 일
    now: Option<TaskNow>,
    sight: Sight,
}

impl State {
    /// 리드에게 하는 말에서 이 태스크를 뗐는가.
    pub fn apart(&self) -> bool {
        self.sight.apart
    }

    pub fn set_apart(&mut self) {
        self.sight.apart = true;
    }
}
