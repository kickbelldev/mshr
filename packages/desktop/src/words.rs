//! 앱이 쓰는 말. 컴퓨터의 언어를 따르고, 메뉴(View > Language)에서 고르면 그것을 기억한다.
//! 번역은 words/ko.json 하나에 있고 다리(bridge/words.ts)도 같은 것을 읽는다. 열쇠가 영어 글 그대로라 번역이 없으면 영어로 보인다.
//!
//! 화면에 보일 글은 say!로 적는다. 그리는 순간이 아니라 미리 받아 두는 글은 word!로 적어 두고 그릴 때 say를 부른다.
//! 빠진 번역은 bridge/words.test.ts가 이 폴더의 글을 읽어 알린다.

use std::{
    collections::HashMap,
    env, fs,
    path::PathBuf,
    sync::{
        LazyLock,
        atomic::{AtomicBool, Ordering},
    },
};

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub enum Language {
    #[serde(rename = "en")]
    English,
    #[serde(rename = "ko")]
    Korean,
}

impl Language {
    pub fn code(self) -> &'static str {
        match self {
            Self::English => "en",
            Self::Korean => "ko",
        }
    }

    fn of_locale(locale: &str) -> Self {
        if locale.split(['-', '_', '.']).next().is_some_and(|name| name.eq_ignore_ascii_case("ko")) { Self::Korean } else { Self::English }
    }
}

/// 앱의 설정. 고르지 않았으면 컴퓨터의 언어를 따른다.
#[derive(Default, Deserialize, Serialize)]
struct Settings {
    #[serde(skip_serializing_if = "Option::is_none")]
    language: Option<Language>,
}

static KOREAN: AtomicBool = AtomicBool::new(false);

#[derive(Deserialize)]
struct Book {
    app: HashMap<String, String>,
}
static BOOK: LazyLock<Book> = LazyLock::new(|| serde_json::from_str(include_str!("../words/ko.json")).expect("words/ko.json"));

/// 상태 폴더의 desktop/. 자리는 core의 state-home.ts와 같다.
fn settings_path() -> Option<PathBuf> {
    let set = |name| env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from);
    let state = set("MSHR_STATE_DIR").or_else(|| Some(set("XDG_STATE_HOME").or_else(|| Some(env::home_dir()?.join(".local/state")))?.join("mshr")))?;
    Some(state.join("desktop/settings.json"))
}

/// 사용자가 고른 말. 없으면 컴퓨터를 따른다.
pub fn chosen() -> Option<Language> {
    let text = fs::read_to_string(settings_path()?).ok()?;
    serde_json::from_str::<Settings>(&text).ok()?.language
}

/// 고른 말을 기억하고 바로 쓴다.
pub fn choose(language: Option<Language>) {
    let write = || -> anyhow::Result<()> {
        let path = settings_path().ok_or_else(|| anyhow::anyhow!("no home folder"))?;
        fs::create_dir_all(path.parent().expect("desktop/"))?;
        Ok(fs::write(path, serde_json::to_string(&Settings { language })? + "\n")?)
    };
    if let Err(error) = write() {
        eprintln!("mshr: could not save the language: {error}");
    }
    speak(language);
}

pub fn speak(language: Option<Language>) {
    let language = language.unwrap_or_else(|| Language::of_locale(&sys_locale::get_locale().unwrap_or_default()));
    KOREAN.store(language == Language::Korean, Ordering::Relaxed);
}

pub fn language() -> Language {
    if KOREAN.load(Ordering::Relaxed) { Language::Korean } else { Language::English }
}

/// 이 글을 지금 쓰는 말로.
pub fn say(text: &'static str) -> &'static str {
    match language() {
        Language::English => text,
        Language::Korean => BOOK.app.get(text).map_or(text, String::as_str),
    }
}

/// {이름} 자리에 값을 넣는다. 넣은 값 안의 괄호는 건드리지 않는다.
pub fn fill(text: &str, values: &[(&str, &dyn std::fmt::Display)]) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once('{') {
        out.push_str(before);
        let value = after.split_once('}').and_then(|(name, after)| Some((values.iter().find(|(known, _)| *known == name)?.1, after)));
        match value {
            Some((value, after)) => {
                out.push_str(&value.to_string());
                rest = after;
            }
            None => {
                out.push('{');
                rest = after;
            }
        }
    }
    out + rest
}

macro_rules! say {
    ($text:literal) => {
        $crate::words::say($text)
    };
    ($text:literal, $($name:ident = $value:expr),+ $(,)?) => {
        $crate::words::fill($crate::words::say($text), &[$((stringify!($name), &$value as &dyn std::fmt::Display)),+])
    };
}

/// 나중에 words::say로 옮길 글.
macro_rules! word {
    ($text:literal) => {
        $text
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_the_locale_of_the_computer() {
        for locale in ["ko", "ko-KR", "ko_KR.UTF-8"] {
            assert_eq!(Language::of_locale(locale), Language::Korean, "{locale}");
        }
        for locale in ["", "C", "en-US", "kok-IN"] {
            assert_eq!(Language::of_locale(locale), Language::English, "{locale}");
        }
    }

    #[test]
    fn fills_in_values_once() {
        assert_eq!(fill("{at} of {count}, {other}", &[("at", &1), ("count", &"{at}")]), "1 of {at}, {other}");
        assert_eq!(BOOK.app.get("Skills").map(String::as_str), Some("스킬"));
    }
}
