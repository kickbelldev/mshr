//! 앱을 껐다 켜도 남는 것: 보내지 않은 말과 붙인 파일, 마지막에 고른 프로젝트와 에이전트와 모델. 상태 폴더의 desktop/drafts.json에 둔다.
//! 다음 일의 기본값이 되는 설정은 여기가 아니라 @mshr/settings에 있다.

use std::{collections::BTreeMap, env, fs, path::PathBuf, time::Duration};

use gpui::{App, Context, SharedString};
use serde::{Deserialize, Serialize};

use crate::app::Desk;

/// 요청 창에 쓰던 말의 이름. 나머지는 일의 key로 부른다.
pub const REQUEST: SharedString = SharedString::new_static("request");

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct Kept {
    pub project: Option<SharedString>,
    pub agent: Option<SharedString>,
    /// 에이전트마다 고른 모델. 없으면 에이전트의 설정을 따른다.
    pub models: BTreeMap<SharedString, SharedString>,
    pub teaching: bool,
    /// 고친 폴더를 마지막으로 연 앱
    pub opener: Option<SharedString>,
    pub drafts: BTreeMap<SharedString, Unsent>,
    /// 0.1.2까지 여기 있던 설정. 다리가 옮기기 전에 먼저 적어도 없어지지 않게 그대로 둔다.
    #[serde(flatten)]
    pub old: BTreeMap<String, serde_json::Value>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct Unsent {
    pub text: String,
    pub files: Vec<SharedString>,
}

/// 상태 폴더. @mshr/project의 state-home.ts와 같다.
pub fn state() -> Option<PathBuf> {
    let set = |name| env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from);
    set("MSHR_STATE_DIR").or_else(|| Some(set("XDG_STATE_HOME").or_else(|| Some(env::home_dir()?.join(".local/state")))?.join("mshr")))
}

/// 앱만 쓰는 폴더(desktop/)의 파일.
pub fn place(name: &str) -> Option<PathBuf> {
    Some(state()?.join("desktop").join(name))
}

impl Kept {
    pub fn read() -> Self {
        let text = place("drafts.json").and_then(|path| fs::read_to_string(path).ok());
        let mut kept: Self = text.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
        // 그새 지운 파일은 붙일 수 없다.
        for unsent in kept.drafts.values_mut() {
            unsent.files.retain(|file| fs::exists(file.as_ref()).unwrap_or(false));
        }
        kept
    }

    fn write(&self) {
        let write = || -> anyhow::Result<()> {
            let path = place("drafts.json").ok_or_else(|| anyhow::anyhow!("no home folder"))?;
            fs::create_dir_all(path.parent().expect("desktop/"))?;
            // 쓰다가 꺼져도 앞의 것이 남는다.
            let half = path.with_extension("json.new");
            fs::write(&half, serde_json::to_string(self)? + "\n")?;
            Ok(fs::rename(half, path)?)
        };
        if let Err(error) = write() {
            eprintln!("mshr: could not save what you were writing: {error}");
        }
    }
}

impl Desk {
    /// 바뀌면 잠시 뒤에 적는다. 글자마다 적지 않는다.
    pub fn keep_soon(&mut self, cx: &mut Context<Self>) {
        if self.keeping.is_some() {
            return;
        }
        self.keeping = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(500)).await;
            this.update(cx, |this, cx| {
                this.keeping = None;
                this.keep_now(cx);
            })
            .ok();
        }));
    }

    pub fn keep_now(&mut self, cx: &App) {
        let now = self.unsent(cx);
        if now != self.kept {
            now.write();
            self.kept = now;
        }
    }

    fn unsent(&self, cx: &App) -> Kept {
        // 아직 열지 않은 일에 쓰던 말은 칸이 없으므로 그대로 옮긴다.
        let mut drafts: BTreeMap<_, _> = self.kept.drafts.iter().map(|(key, unsent)| (key.clone(), Unsent { files: vec![], ..unsent.clone() })).collect();
        for (key, input) in self.chats.iter().chain([(&REQUEST, self.composer.input())]) {
            drafts.insert(key.clone(), Unsent { text: input.read(cx).text().to_string(), files: vec![] });
        }
        for (key, attached) in &self.attached {
            drafts.entry(key.clone()).or_default().files = attached.files.clone();
        }
        drafts.retain(|_, unsent| !unsent.text.trim().is_empty() || !unsent.files.is_empty());
        Kept { drafts, opener: self.opener.clone(), old: self.kept.old.clone(), ..self.composer.kept() }
    }

    /// 지운 일에 쓰던 말은 남기지 않는다.
    pub fn forget(&mut self, key: &SharedString) {
        self.chats.remove(key);
        self.attached.remove(key);
        if self.kept.drafts.remove(key).is_some() {
            self.kept.write();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_what_was_written() {
        let kept = Kept { agent: Some("codex".into()), drafts: BTreeMap::from([(REQUEST, Unsent { text: "쓰던 글".into(), files: vec!["/a.png".into()] })]), ..Kept::default() };
        let read: Kept = serde_json::from_str(&serde_json::to_string(&kept).unwrap()).unwrap();
        assert_eq!(read, kept);
        // 앞 판에 없던 칸은 기본값이다.
        assert_eq!(serde_json::from_str::<Kept>("{}").unwrap(), Kept::default());
        // 앞 판이 적은 설정은 다리가 옮길 때까지 남는다.
        let old: Kept = serde_json::from_str(r#"{"agent":"codex","apart":false}"#).unwrap();
        assert!(serde_json::to_string(&old).unwrap().contains(r#""apart":false"#));
    }
}
