//! 스킬을 읽고, 쓰고, 모으는 판. 설정 화면(전역)과 프로젝트 화면이 저마다 하나씩 쓴다.

mod bench;
pub mod wire;

use std::collections::HashMap;

use gpui::SharedString;

use bench::Bench;

pub use bench::Then;

#[derive(Default)]
pub struct State {
    /// 열쇠는 프로젝트의 id이고, 설정 화면이면 비어 있다.
    benches: HashMap<SharedString, Bench>,
}
