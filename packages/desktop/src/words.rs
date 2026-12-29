//! 앱이 쓰는 말. 컴퓨터의 언어를 따르고, 메뉴(View > Language)에서 고르면 그것을 기억한다.
//! 앱에만 있는 글은 words/에, 지도 화면과 함께 쓰는 글은 packages/ui/words에 말마다 한 파일씩 있고 다리(bridge/words.ts)도 같은 것을 읽는다.
//! 열쇠가 영어 글 그대로라 번역이 없으면 영어로 보인다. 말을 더하는 법은 packages/desktop/README.md의 "언어"에 있다.
//!
//! 화면에 보일 글은 say!로 적는다. 그리는 순간이 아니라 미리 받아 두는 글은 word!로 적어 두고 그릴 때 say를 부른다.
//! 빠진 번역은 bridge/words.test.ts가 이 폴더의 글을 읽어 알린다.

use std::{
    collections::HashMap,
    env, fs,
    path::PathBuf,
    sync::{
        OnceLock,
        atomic::{AtomicUsize, Ordering},
    },
};

use serde::{Deserialize, Serialize, Serializer};

struct Spoken {
    code: &'static str,
    /// 그 말로 적은 이름
    name: &'static str,
    /// 앱에만 있는 글
    book: &'static str,
    /// 지도 화면과 함께 쓰는 글
    map: &'static str,
}

macro_rules! languages {
    ($($code:literal $name:literal),+ $(,)?) => {
        [
            Spoken { code: "en", name: "English", book: r#"{"app":{}}"#, map: "{}" },
            $(Spoken {
                code: $code,
                name: $name,
                book: include_str!(concat!("../words/", $code, ".json")),
                map: include_str!(concat!("../../ui/words/", $code, ".json")),
            }),+
        ]
    };
}
/// 고를 수 있는 말. 메뉴에 이 순서로 나온다.
static LANGUAGES: [Spoken; 9] = languages![
    "ko" "한국어",
    "ja" "日本語",
    "zh-Hans" "简体中文",
    "zh-Hant" "繁體中文",
    "es" "Español",
    "fr" "Français",
    "de" "Deutsch",
    "pt-BR" "Português (Brasil)",
];

/// LANGUAGES의 자리. 0은 영어다.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Language(usize);

impl Language {
    pub fn all() -> impl Iterator<Item = Self> {
        (0..LANGUAGES.len()).map(Self)
    }

    pub fn code(self) -> &'static str {
        LANGUAGES[self.0].code
    }

    pub fn name(self) -> &'static str {
        LANGUAGES[self.0].name
    }

    fn of_code(code: &str) -> Option<Self> {
        Self::all().find(|language| language.code() == code)
    }

    /// 컴퓨터가 알려 준 이름("pt_PT.UTF-8", "zh-Hant-TW")에 가장 가까운 말. 없으면 영어.
    fn of_locale(locale: &str) -> Self {
        let mut parts = locale.split(['-', '_', '.', '@']);
        let name = parts.next().unwrap_or_default().to_ascii_lowercase();
        // 중국어는 글자가 둘이다. 글자가 적혀 있지 않으면 지역으로 안다.
        let code = if name == "zh" {
            let traditional = parts.find_map(|part| match part.to_ascii_lowercase().as_str() {
                "hant" | "tw" | "hk" | "mo" => Some(true),
                "hans" => Some(false),
                _ => None,
            });
            if traditional == Some(true) { "zh-Hant" } else { "zh-Hans" }
        } else {
            &name
        };
        Self::of_code(code).or_else(|| Self::all().find(|language| language.code().split('-').next() == Some(code))).unwrap_or_default()
    }

    /// 이 말의 번역. 처음 쓸 때 읽는다.
    fn book(self) -> &'static HashMap<String, String> {
        static BOOKS: [OnceLock<HashMap<String, String>>; LANGUAGES.len()] = [const { OnceLock::new() }; LANGUAGES.len()];
        BOOKS[self.0].get_or_init(|| {
            let spoken = &LANGUAGES[self.0];
            let mut words: HashMap<String, String> = serde_json::from_str(spoken.map).expect(spoken.code);
            words.extend(serde_json::from_str::<Book>(spoken.book).expect(spoken.code).app);
            words
        })
    }
}

impl Serialize for Language {
    fn serialize<S: Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        to.serialize_str(self.code())
    }
}

/// 앱의 설정. 고르지 않았으면 컴퓨터의 언어를 따른다.
#[derive(Default, Deserialize, Serialize)]
struct Settings {
    #[serde(skip_serializing_if = "Option::is_none")]
    language: Option<String>,
}

#[derive(Deserialize)]
struct Book {
    app: HashMap<String, String>,
}

static NOW: AtomicUsize = AtomicUsize::new(0);

/// 상태 폴더의 desktop/. 자리는 core의 state-home.ts와 같다.
fn settings_path() -> Option<PathBuf> {
    let set = |name| env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from);
    let state = set("MSHR_STATE_DIR").or_else(|| Some(set("XDG_STATE_HOME").or_else(|| Some(env::home_dir()?.join(".local/state")))?.join("mshr")))?;
    Some(state.join("desktop/settings.json"))
}

/// 사용자가 고른 말. 고르지 않았거나 이 앱이 모르는 말이면 컴퓨터를 따른다.
pub fn chosen() -> Option<Language> {
    let text = fs::read_to_string(settings_path()?).ok()?;
    Language::of_code(&serde_json::from_str::<Settings>(&text).ok()?.language?)
}

/// 고른 말을 기억하고 바로 쓴다.
pub fn choose(language: Option<Language>) {
    let write = || -> anyhow::Result<()> {
        let path = settings_path().ok_or_else(|| anyhow::anyhow!("no home folder"))?;
        fs::create_dir_all(path.parent().expect("desktop/"))?;
        Ok(fs::write(path, serde_json::to_string(&Settings { language: language.map(|language| language.code().into()) })? + "\n")?)
    };
    if let Err(error) = write() {
        eprintln!("mshr: could not save the language: {error}");
    }
    speak(language);
}

pub fn speak(language: Option<Language>) {
    let language = language.unwrap_or_else(|| Language::of_locale(&sys_locale::get_locale().unwrap_or_default()));
    NOW.store(language.0, Ordering::Relaxed);
}

pub fn language() -> Language {
    Language(NOW.load(Ordering::Relaxed))
}

/// 이 글을 지금 쓰는 말로.
pub fn say(text: &'static str) -> &'static str {
    language().book().get(text).map_or(text, String::as_str)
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
        for (locale, code) in [
            ("ko", "ko"), ("ko-KR", "ko"), ("ko_KR.UTF-8", "ko"), ("ja-JP", "ja"), ("es-419", "es"), ("fr_CA.UTF-8", "fr"), ("de-AT", "de"),
            ("pt-BR", "pt-BR"), ("pt_PT.UTF-8", "pt-BR"), ("zh-Hans-CN", "zh-Hans"), ("zh_CN.UTF-8", "zh-Hans"), ("zh", "zh-Hans"),
            ("zh-Hant-TW", "zh-Hant"), ("zh_TW.UTF-8", "zh-Hant"), ("zh-HK", "zh-Hant"), ("zh-Hans-HK", "zh-Hans"),
            ("", "en"), ("C", "en"), ("en-US", "en"), ("kok-IN", "en"), ("it-IT", "en"),
        ] {
            assert_eq!(Language::of_locale(locale).code(), code, "{locale}");
        }
    }

    #[test]
    fn reads_every_language() {
        for language in Language::all().skip(1) {
            assert!(language.book().contains_key("Skills"), "{}", language.code());
            assert!(language.book().contains_key("Approve"), "{}", language.code());
        }
        assert_eq!(Language::of_code("ko").map(|korean| korean.book()["Skills"].as_str()), Some("스킬"));
    }

    #[test]
    fn fills_in_values_once() {
        assert_eq!(fill("{at} of {count}, {other}", &[("at", &1), ("count", &"{at}")]), "1 of {at}, {other}");
    }
}
