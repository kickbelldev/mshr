//! 앱이 하는 일마다 하나. 이름은 백본(bridge/features)과 같다. 저마다 화면의 상태(State)와 백본과 주고받는 모양(wire.rs)을 갖고,
//! State의 칸은 그 기능 안에서만 보여 다른 곳에서는 그 기능이 내놓은 것만 부를 수 있다.

pub mod board;
pub mod context;
pub mod handover;
pub mod map;
pub mod projects;
pub mod results;
pub mod schedules;
pub mod services;
pub mod settings;
pub mod skills;
pub mod talk;
pub mod task;
