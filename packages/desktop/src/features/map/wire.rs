//! 백본의 같은 기능(bridge/features/map/)과 주고받는 모양. Command는 앱이 시키는 것이다.

use gpui::SharedString;
use serde::{Deserialize, Serialize};

use crate::{
    bridge::Sent,
    features::{
        task::wire::Detail,
    },
    lib::wire::{Block, Mark, Party, Row, Said},
};

#[derive(Clone, Debug, Deserialize)]
pub struct Item {
    #[serde(flatten)]
    pub row: Row,
    pub about: SharedString,
    pub selected: bool,
    pub dim: bool,
    pub fresh: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Column {
    pub label: SharedString,
    pub mark: Mark,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Branch {
    pub label: Option<SharedString>,
    pub fresh: bool,
    pub items: Vec<Item>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Fold {
    pub label: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    pub id: SharedString,
    pub name: SharedString,
    pub labeled: bool,
    pub count: usize,
    pub fresh: bool,
    pub label_width: f32,
    pub column_widths: Vec<f32>,
    pub columns: Vec<Column>,
    pub rows: Vec<Branch>,
    pub fold: Option<Fold>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Cell {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    /// 제목 아래에 무엇을 하는지, 왜 실패했는지까지 보인다.
    #[serde(default)]
    pub big: bool,
    pub item: Option<Item>,
    pub table: Option<Table>,
    /// 이 칸에서 답할 물음
    pub ask: Option<SharedString>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EdgeTone {
    Plain,
    Live,
    Next,
    Hot,
    Dim,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Edge {
    #[serde(deserialize_with = "steps")]
    pub d: Vec<Step>,
    pub tone: EdgeTone,
}

/// layout.ts가 쓰는 SVG 경로 명령. 좌표는 모두 절대 좌표다.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Step {
    Move([f32; 2]),
    Line([f32; 2]),
    Curve([f32; 6]),
}

fn steps<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Vec<Step>, D::Error> {
    let text = String::deserialize(from)?;
    parse_steps(&text).ok_or_else(|| serde::de::Error::custom(format!("unreadable path: {text}")))
}

fn parse_steps(text: &str) -> Option<Vec<Step>> {
    let starts: Vec<usize> = text.match_indices(['M', 'L', 'C']).map(|(i, _)| i).collect();
    let mut steps = Vec::with_capacity(starts.len());
    for (n, &start) in starts.iter().enumerate() {
        let end = starts.get(n + 1).copied().unwrap_or(text.len());
        let numbers = text[start + 1..end]
            .split([',', ' '])
            .filter(|part| !part.is_empty())
            .map(|part| part.parse::<f32>().ok())
            .collect::<Option<Vec<f32>>>()?;
        steps.push(match text.as_bytes()[start] {
            b'M' => Step::Move(numbers.try_into().ok()?),
            b'L' => Step::Line(numbers.try_into().ok()?),
            _ => Step::Curve(numbers.try_into().ok()?),
        });
    }
    matches!(steps.first(), Some(Step::Move(_))).then_some(steps)
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Right,
    Down,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AskKind {
    Answer,
    Approval,
    /// 연결된 도구를 써도 되는가
    Tool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Choice {
    pub text: SharedString,
    pub pick: SharedString,
    pub recommended: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Basis {
    pub row: Row,
    pub summary: Option<SharedString>,
}

/// 에이전트가 쓰려는 연결된 도구. name은 에이전트가 부르는 이름이고, given은 거기에 넘길 것이다.
#[derive(Clone, Debug, Deserialize)]
pub struct ToolUse {
    pub service: SharedString,
    pub name: SharedString,
    pub given: Vec<Given>,
    /// 속한 프로젝트가 있어, 거기서 계속 허락할 수 있다.
    pub lasting: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Given {
    pub name: SharedString,
    pub value: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Ask {
    pub key: SharedString,
    pub kind: AskKind,
    pub id: Option<SharedString>,
    pub who: Party,
    pub question: Vec<Block>,
    pub context: Vec<Block>,
    pub options: Vec<Choice>,
    pub basis: Vec<Basis>,
    /// kind가 Tool일 때만 있다.
    pub tool: Option<ToolUse>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Stat {
    pub value: SharedString,
    pub name: SharedString,
    pub failed: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Map {
    pub stats: Vec<Stat>,
    pub width: f32,
    pub height: f32,
    pub direction: Direction,
    pub edges: Vec<Edge>,
    pub cells: Vec<Cell>,
    /// 아직 시작하지 않은 계획
    pub draft: bool,
    pub asks: Vec<Ask>,
    pub messages: Vec<Said>,
    pub detail: Option<Detail>,
}

impl Map {
    /// 카드에 자리가 없어 아래쪽에서 답할 물음.
    pub fn loose_asks(&self) -> impl Iterator<Item = &Ask> {
        self.asks.iter().filter(|ask| !self.cells.iter().any(|cell| cell.ask.as_ref() == Some(&ask.key)))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReplyKind {
    Answer,
    Approve,
    Reject,
}

/// 연결된 도구를 이번만, 이 작업에서 계속, 이 프로젝트에서 계속 쓰게 하거나 쓰지 않게 한다.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Permit {
    Once,
    Work,
    Project,
    No,
}

/// 앱이 백본에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    Width { width: f32 },
    Select { id: Option<SharedString> },
    Fold { id: SharedString },
    Height { key: SharedString, height: f32 },
    Reply {
        key: SharedString,
        kind: ReplyKind,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        choice: Option<SharedString>,
    },
    /// text는 거절하며 전할 말. 없어도 된다.
    Permit { key: SharedString, r#as: Permit, text: String },
}

impl Sent for Command {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{features::talk::wire::LeadAction, wire::Scene};

    /// 백본이 실제로 만든 화면(scene.test.ts가 고쳐 쓴다)을 앱이 읽을 수 있는가.
    #[test]
    fn reads_the_scene_the_bridge_writes() {
        let scene: Scene = serde_json::from_str(include_str!("../../../bridge/features/map/scene.fixture.json")).unwrap();
        let map = scene.map.unwrap();
        let request = scene.request.unwrap();
        assert_eq!((request.action, request.take.is_some()), (Some(LeadAction::Stop), false));
        assert_eq!(map.cells.iter().filter(|cell| cell.ask.is_some()).count(), 1);
        assert_eq!(map.loose_asks().count(), 2);
        let tool = map.asks.iter().find_map(|ask| ask.tool.as_ref()).unwrap();
        assert_eq!((tool.service.as_str(), tool.given[0].value.as_str(), tool.lasting), ("Gmail", "a@b.c", true));
        assert!(map.asks.iter().any(|ask| ask.kind == AskKind::Approval && ask.options[0].pick == "short" && ask.options[0].recommended));
        assert_eq!(scene.home.unwrap().name, "가게");
        let detail = map.detail.unwrap();
        assert!(detail.folds.iter().any(|fold| fold.said.is_some()) && detail.folds.iter().any(|fold| fold.rows.is_some()));
    }

    #[test]
    fn says_what_the_user_permits() {
        let sent = |r#as| serde_json::to_string(&Command::Permit { key: "t1".into(), r#as, text: String::new() }).unwrap();
        assert_eq!(sent(Permit::Project), r#"{"do":"permit","key":"t1","as":"project","text":""}"#);
        assert_eq!(sent(Permit::No), r#"{"do":"permit","key":"t1","as":"no","text":""}"#);
    }

    #[test]
    fn reads_the_paths_layout_ts_writes() {
        assert_eq!(
            parse_steps("M20,45 L208,45 C222,45 222,-7.5 236,-7.5 L244,1e-7"),
            Some(vec![
                Step::Move([20., 45.]),
                Step::Line([208., 45.]),
                Step::Curve([222., 45., 222., -7.5, 236., -7.5]),
                Step::Line([244., 1e-7]),
            ])
        );
        assert_eq!(parse_steps("L1,2"), None);
        assert_eq!(parse_steps("M1,2 C3,4"), None);
    }
}
