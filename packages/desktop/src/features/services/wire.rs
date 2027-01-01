//! 백본의 같은 기능(bridge/features/services/)과 주고받는 모양. Command는 앱이 시키는 것이다.

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::bridge::Sent;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Connected,
    /// 켜져 있지만, 이어지는지는 에이전트가 일할 때 안다.
    Added,
    Login,
    /// 브라우저에서 로그인하기를 기다린다.
    Waiting,
    Failed,
    Off,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Row {
    pub id: SharedString,
    pub name: SharedString,
    pub state: State,
    pub note: SharedString,
}

/// 깔린 에이전트 하나에 이어 둔 것. rows가 없거나 비었으면 note가 까닭을 말한다.
#[derive(Clone, Debug, Deserialize)]
pub struct Group {
    pub agent: SharedString,
    pub label: SharedString,
    pub logo: SharedString,
    pub asking: bool,
    pub rows: Option<Vec<Row>>,
    pub note: SharedString,
}

/// 앱이 백본에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    Services,
    Login { agent: SharedString, id: SharedString },
    Unlogin { agent: SharedString, id: SharedString },
}

impl Sent for Command {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::Output;

    /// 백본이 실제로 만든 목록 (services.test.ts가 고쳐 쓴다).
    #[test]
    fn reads_the_services_the_bridge_found() {
        let Output::Services(groups) = serde_json::from_str(include_str!("../../../bridge/features/services/services.fixture.json")).unwrap() else { panic!() };
        let rows = groups[0].rows.as_ref().unwrap();
        assert_eq!(rows.iter().map(|row| row.state).collect::<Vec<_>>(), [State::Connected, State::Login, State::Failed]);
        assert!(groups[1].rows.is_none());
        let sent = serde_json::to_string(&Command::Login { agent: "claude".into(), id: "claude.ai Gmail".into() }).unwrap();
        assert_eq!(sent, r#"{"do":"login","agent":"claude","id":"claude.ai Gmail"}"#);
        assert_eq!(serde_json::to_string(&Command::Services).unwrap(), r#"{"do":"services"}"#);
    }
}
