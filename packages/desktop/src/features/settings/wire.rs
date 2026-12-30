//! 다리의 같은 기능(bridge/features/settings/)과 주고받는 모양. Command는 앱이 시키는 것이다.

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

/// 실제로 쓸 값. 설정을 더하면 여기에도 한 줄을 더한다. 언어는 lib/words.rs가 안다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct Settings {
    pub apart: bool,
    pub review: bool,
    pub confirm: bool,
}

impl AllSettings {
    /// 이 프로젝트에서 쓸 값. 프로젝트가 없으면 모든 프로젝트의 기본값이다.
    pub fn of(&self, project: Option<&SharedString>) -> &Settings {
        &project.and_then(|id| self.projects.get(id)).unwrap_or(&self.all).now
    }

    /// 이 프로젝트에서 따로 고른 것. 기본값을 따르면 None이다.
    pub fn chosen(&self, project: &SharedString, name: &str) -> Option<bool> {
        self.projects.get(project)?.chosen.get(name)?.as_bool()
    }
}

/// 앱이 다리에 보내는 한 줄.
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
        assert_eq!(settings.of(None), &Settings { apart: false, review: true, confirm: true });
        assert_eq!(settings.of(Some(&"shop".into())), &Settings { apart: true, review: true, confirm: false });
        assert_eq!(settings.of(Some(&"gone".into())), settings.of(None));
        assert_eq!((settings.chosen(&"shop".into(), "apart"), settings.chosen(&"shop".into(), "review")), (Some(true), None));
        let set = Command::Set { project: None, name: "apart", value: false.into() };
        assert_eq!(serde_json::to_string(&set).unwrap(), r#"{"do":"set","project":null,"name":"apart","value":false}"#);
    }
}
