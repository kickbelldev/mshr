//! 백본의 같은 기능(bridge/features/settings/)과 주고받는 모양. Command는 앱이 시키는 것이다.

use std::collections::HashMap;

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::bridge::Sent;

/// 설정. 어느 값이 이기는지는 @mshr/settings가 정하고 여기서는 합친 값을 받는다. 모양은 bridge/features/settings/settings.ts의 `SettingsDesk`와 짝이다.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct AllSettings {
    /// 모든 프로젝트의 기본값
    all: SettingsLayer,
    projects: HashMap<SharedString, SettingsLayer>,
}

#[derive(Clone, Debug, Default, Deserialize)]
struct SettingsLayer {
    /// 그 자리에서 고른 것만
    chosen: HashMap<SharedString, serde_json::Value>,
    now: Settings,
}

/// 고른 값. 켜고 끄는 설정에는 On과 Off만 있고, Auto는 일을 맡은 에이전트가 정한다는 것이다.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(from = "serde_json::Value", into = "serde_json::Value")]
pub enum Way {
    #[default]
    Auto,
    On,
    Off,
}

impl From<serde_json::Value> for Way {
    fn from(value: serde_json::Value) -> Self {
        value.as_bool().map_or(Self::Auto, Self::from)
    }
}

impl From<bool> for Way {
    fn from(on: bool) -> Self {
        if on { Self::On } else { Self::Off }
    }
}

impl From<Way> for serde_json::Value {
    fn from(way: Way) -> Self {
        match way {
            Way::Auto => "auto".into(),
            Way::On => true.into(),
            Way::Off => false.into(),
        }
    }
}

/// 실제로 쓸 값. 설정을 더하면 여기에도 한 줄을 더한다. 언어는 lib/words.rs가 안다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct Settings {
    /// 내 폴더 대신 worktree에서 고친다.
    pub apart: Way,
    pub review: bool,
    pub confirm: bool,
}

impl AllSettings {
    /// 이 프로젝트에서 쓸 값. 프로젝트가 없으면 모든 프로젝트의 기본값이다.
    pub fn of(&self, project: Option<&SharedString>) -> &Settings {
        &project.and_then(|id| self.projects.get(id)).unwrap_or(&self.all).now
    }

    /// 이 프로젝트에서 따로 고른 것. 기본값을 따르면 None이다.
    pub fn chosen(&self, project: &SharedString, name: &str) -> Option<Way> {
        self.projects.get(project)?.chosen.get(name).cloned().map(Way::from)
    }
}

/// 앱이 백본에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    Set { project: Option<SharedString>, name: &'static str, value: serde_json::Value },
}

impl Sent for Command {}

#[cfg(test)]
mod tests {
    use super::*;

    /// 전역과 프로젝트의 설정 (settings.test.ts가 고쳐 쓴다).
    #[test]
    fn reads_the_settings_the_bridge_merged() {
        let settings: AllSettings = serde_json::from_str(include_str!("../../../bridge/features/settings/settings.fixture.json")).unwrap();
        assert_eq!(settings.of(None), &Settings { apart: Way::Off, review: true, confirm: true });
        assert_eq!(settings.of(Some(&"shop".into())), &Settings { apart: Way::On, review: true, confirm: false });
        assert_eq!(settings.of(Some(&"gone".into())), settings.of(None));
        assert_eq!((settings.chosen(&"shop".into(), "apart"), settings.chosen(&"shop".into(), "review")), (Some(Way::On), None));
        assert_eq!(serde_json::from_str::<Settings>(r#"{"apart":"auto","review":true,"confirm":true}"#).unwrap().apart, Way::Auto);
        assert_eq!(serde_json::to_string(&[Way::Auto, Way::On, Way::Off]).unwrap(), r#"["auto",true,false]"#);
        let set = Command::Set { project: None, name: "apart", value: false.into() };
        assert_eq!(serde_json::to_string(&set).unwrap(), r#"{"do":"set","project":null,"name":"apart","value":false}"#);
    }
}
