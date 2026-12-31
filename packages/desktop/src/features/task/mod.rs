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

    /// 시킨 것이 되지 않았으니 다시 시킬 수 있다.
    pub fn failed(&mut self) {
        self.sight.failed();
    }

    pub fn set_apart(&mut self) {
        self.sight.apart = true;
    }
}
