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

/// 화면에 보일 경로. 홈 폴더는 ~로 줄인다. 백본의 lib/env.ts와 같다.
pub fn tilde(path: &str) -> String {
    shorten(path, env::home_dir().as_deref().and_then(|home| home.to_str()).unwrap_or_default())
}

fn shorten(path: &str, home: &str) -> String {
    match path.strip_prefix(home) {
        Some(rest) if !home.is_empty() && (rest.is_empty() || rest.starts_with('/')) => format!("~{rest}"),
        _ => path.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::shorten;

    #[test]
    fn shortens_only_the_home_folder() {
        assert_eq!(shorten("/Users/kim/work/shop", "/Users/kim"), "~/work/shop");
        assert_eq!(shorten("/Users/kim", "/Users/kim"), "~");
        assert_eq!(shorten("/Users/kimchi/shop", "/Users/kim"), "/Users/kimchi/shop");
        assert_eq!(shorten("/srv/shop", ""), "/srv/shop");
    }
}
