//! 앱이 적는 것의 자리.

use std::{env, path::PathBuf};

/// 상태 폴더. @mshr/project의 state-home.ts와 같다.
pub fn state() -> Option<PathBuf> {
    let set = |name| env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from);
    set("MSHR_STATE_DIR").or_else(|| Some(set("XDG_STATE_HOME").or_else(|| Some(env::home_dir()?.join(".local/state")))?.join("mshr")))
}

/// 앱만 쓰는 폴더(desktop/)의 파일.
pub fn place(name: &str) -> Option<PathBuf> {
    Some(state()?.join("desktop").join(name))
}
