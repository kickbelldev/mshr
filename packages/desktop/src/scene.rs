//! 다리(bridge/scene.ts)가 보내는 화면 한 장. 모양은 그쪽의 `Scene`과 짝이다.

use std::sync::Arc;

use gpui::SharedString;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Done,
    Failed,
    Blocked,
    Working,
    User,
    Lead,
    Member,
    Queued,
    #[default]
    Pending,
    Removed,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Mark {
    pub icon: Option<SharedString>,
    pub logo: Option<SharedString>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Row {
    pub id: SharedString,
    pub title: SharedString,
    pub mono: bool,
    pub tone: Tone,
    pub look: SharedString,
    pub icon: SharedString,
    pub mark: Mark,
    pub by: Option<SharedString>,
    pub note: SharedString,
}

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
pub enum BlockKind {
    Text,
    Heading,
    Item,
    Quote,
    Code,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Run {
    pub text: SharedString,
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub code: bool,
    pub link: Option<SharedString>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Block {
    pub kind: BlockKind,
    pub runs: Vec<Run>,
    #[serde(default)]
    pub depth: usize,
    pub mark: Option<SharedString>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Party {
    pub name: SharedString,
    pub id: Option<SharedString>,
    pub mark: Option<Mark>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AskKind {
    Answer,
    Approval,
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

#[derive(Clone, Debug, Deserialize)]
pub struct Ask {
    pub key: SharedString,
    pub kind: AskKind,
    pub id: Option<SharedString>,
    pub who: Party,
    pub line: SharedString,
    pub question: Vec<Block>,
    pub context: Vec<Block>,
    pub options: Vec<Choice>,
    pub basis: Vec<Basis>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Said {
    pub from: Party,
    pub to: Vec<Party>,
    pub when: SharedString,
    pub text: Vec<Block>,
    pub answer: Option<Vec<Block>>,
    pub note: Option<SharedString>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Chip {
    pub text: SharedString,
    pub tone: Option<Tone>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Section {
    pub title: SharedString,
    pub blocks: Option<Vec<Block>>,
    pub rows: Option<Vec<Row>>,
    #[serde(default)]
    pub error: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Detail {
    pub row: Row,
    pub id: Option<SharedString>,
    pub chips: Vec<Chip>,
    pub sections: Vec<Section>,
    pub messages: Vec<Said>,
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

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LeadAction {
    Stop,
    Resume,
    Begin,
}

/// 사용자와 리드가 나눈 말 하나.
#[derive(Clone, Debug, Deserialize)]
pub struct Talk {
    pub mine: bool,
    pub text: Vec<Block>,
}

/// 앱에서 맡긴 요청과 그 일을 이끄는 에이전트.
#[derive(Clone, Debug, Deserialize)]
pub struct Request {
    pub key: SharedString,
    pub talk: Vec<Talk>,
    pub agent: Mark,
    pub line: SharedString,
    pub working: bool,
    pub failed: bool,
    pub action: Option<LeadAction>,
}

/// 앱 밖에서 하던 일. 여기서 말을 쓰면 앱이 리드를 붙여 이어 한다.
#[derive(Clone, Debug, Deserialize)]
pub struct Join {
    pub key: SharedString,
    /// 다른 곳에서 아직 돌고 있다. 가져오겠다고 한 뒤에만 말을 쓸 수 있다.
    pub held: Option<Held>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Held {
    pub mark: Mark,
    pub line: SharedString,
}

/// 보고 있는 일이 속한 곳. 프로젝트가 없으면 폴더 이름이다.
#[derive(Clone, Debug, Deserialize)]
pub struct Home {
    pub id: Option<SharedString>,
    pub name: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Scene {
    pub title: SharedString,
    pub home: Option<Home>,
    pub message: Option<SharedString>,
    pub caption: SharedString,
    pub request: Option<Request>,
    pub join: Option<Join>,
    pub plan: SharedString,
    pub map: Option<Map>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Work {
    pub key: SharedString,
    pub title: SharedString,
    pub detail: SharedString,
    /// 속한 프로젝트. 없으면 빈 글이다.
    pub project: SharedString,
    /// 묶음의 제목만으로 알 수 없을 때, 어느 프로젝트나 폴더의 일인지
    pub place: SharedString,
    /// 단계마다 나란한 작업들의 상태
    pub track: Vec<Vec<Tone>>,
    pub when: SharedString,
    pub tone: Tone,
    pub look: SharedString,
    pub icon: SharedString,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GroupKind {
    /// 프로젝트와 상관없이 사용자를 기다리는 일
    You,
    Project,
    /// 어느 프로젝트에도 속하지 않은 일
    Loose,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Group {
    pub id: SharedString,
    pub kind: GroupKind,
    pub title: SharedString,
    pub works: Vec<Work>,
    /// 접혀서 보이지 않는 끝난 일의 수
    pub more: usize,
    /// 모두 펼쳤다.
    pub wide: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Project {
    pub id: SharedString,
    pub name: SharedString,
    pub folders: Vec<Folder>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Folder {
    pub path: SharedString,
    pub label: SharedString,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Agent {
    pub name: SharedString,
    pub label: SharedString,
    pub logo: SharedString,
    pub ready: bool,
}

/// 왼쪽 목록과, 새 요청에서 고를 수 있는 것.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Works {
    pub groups: Vec<Group>,
    pub at: SharedString,
    pub projects: Vec<Project>,
    /// 고르지 않았을 때의 프로젝트
    pub first: Option<SharedString>,
    /// 최근에 쓴 폴더
    pub folders: Vec<Folder>,
    pub agents: Vec<Agent>,
}

/// 옮긴 작업이 쓰는 폴더 가운데 새 프로젝트에 없는 것.
#[derive(Clone, Debug, Deserialize)]
pub struct Moved {
    pub project: SharedString,
    pub name: SharedString,
    pub missing: Vec<Folder>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Started {
    pub ok: bool,
    pub note: SharedString,
}

/// 보낸 답이 기록됐는지.
#[derive(Clone, Debug, Deserialize)]
pub struct Replied {
    pub key: SharedString,
    pub ok: bool,
    pub closed: bool,
    pub note: SharedString,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum How {
    Added,
    Deleted,
    Changed,
    Renamed,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Changed {
    /// 파일의 절대 경로. 저장소가 여럿이어도 겹치지 않는다.
    pub at: SharedString,
    /// 바뀐 저장소가 여럿이면 그 이름
    pub repo: Option<SharedString>,
    pub name: SharedString,
    pub dir: SharedString,
    pub from: Option<SharedString>,
    pub how: How,
    pub added: usize,
    pub removed: usize,
}

/// 코드에서 무엇인지. 색을 고르는 데 쓴다.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Token {
    Keyword,
    String,
    Comment,
    Number,
    Name,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Piece {
    pub text: SharedString,
    pub look: Option<Token>,
    /// 바뀐 줄 안에서 바뀐 단어
    #[serde(default)]
    pub mark: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PartKind {
    Same,
    Fold,
    Changed,
    Added,
    Removed,
}

/// 전과 후의 같은 자리. 각각 (시작하는 줄, 줄 수).
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Part {
    pub kind: PartKind,
    pub old: (usize, usize),
    pub now: (usize, usize),
}

/// 고른 파일의 전과 후 (bridge/diff.ts의 `Diff`).
#[derive(Clone, Debug, Deserialize)]
pub struct Shown {
    pub at: SharedString,
    pub path: SharedString,
    pub old: Vec<Vec<Piece>>,
    pub now: Vec<Vec<Piece>>,
    pub parts: Vec<Part>,
    pub note: Option<SharedString>,
}

impl Shown {
    /// 바뀐 곳의 수
    pub fn changes(&self) -> usize {
        self.parts.iter().filter(|part| !matches!(part.kind, PartKind::Same | PartKind::Fold)).count()
    }
}

/// 보고 있는 일이 바꾼 코드 (bridge/changes.ts의 `Changes`).
#[derive(Clone, Debug, Deserialize)]
pub struct Changes {
    pub added: usize,
    pub removed: usize,
    pub files: Vec<Changed>,
    pub shown: Arc<Shown>,
}

/// 다리가 앱에 보내는 한 줄.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Output {
    Scene(Box<Scene>),
    Desk(Works),
    Replied(Replied),
    Started(Started),
    Changes(Option<Changes>),
    Saved(Option<SharedString>),
    Moved(Moved),
}

/// 앱이 다리에 보내는 한 줄.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Command {
    Width { width: f32 },
    Select { id: Option<SharedString> },
    Fold { id: SharedString },
    Height { key: SharedString, height: f32 },
    Open { key: SharedString },
    Start { project: SharedString, folders: Vec<SharedString>, agent: SharedString, text: String, review: bool },
    /// id가 없으면 새로 만든다.
    Project { id: Option<SharedString>, name: String, folders: Vec<SharedString> },
    Remove { id: SharedString },
    Move { key: SharedString, project: SharedString },
    /// 끝난 일까지 모두 펼치거나 다시 접는다.
    More { id: SharedString },
    Begin,
    Say { text: String },
    /// taken: 먼저 하던 에이전트의 몫까지 가져온다.
    Join { agent: SharedString, text: String, taken: bool },
    Resume,
    Stop,
    Read { path: SharedString },
    Refresh,
    Reply { key: SharedString, kind: ReplyKind, text: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReplyKind {
    Answer,
    Approve,
    Reject,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 다리가 실제로 만든 화면(scene.test.ts가 고쳐 쓴다)을 앱이 읽을 수 있는가.
    #[test]
    fn reads_the_scene_the_bridge_writes() {
        let scene: Scene = serde_json::from_str(include_str!("../bridge/scene.fixture.json")).unwrap();
        let map = scene.map.unwrap();
        assert_eq!(scene.request.unwrap().action, Some(LeadAction::Stop));
        assert_eq!(map.cells.iter().filter(|cell| cell.ask.is_some()).count(), 1);
        assert_eq!(map.loose_asks().count(), 1);
        assert!(map.detail.is_some());
        assert_eq!(scene.home.unwrap().name, "가게");
    }

    #[test]
    fn reads_what_the_bridge_says_about_projects() {
        assert!(matches!(serde_json::from_str(r#"{"saved":null}"#).unwrap(), Output::Saved(None)));
        let Output::Moved(moved) = serde_json::from_str(r#"{"moved":{"project":"p","name":"shop","missing":[{"path":"/dev/web","label":"web"}]}}"#).unwrap() else { panic!() };
        assert_eq!(moved.missing[0].label, "web");
        let sent = |command| serde_json::to_string(&command).unwrap();
        assert_eq!(sent(Command::Project { id: None, name: "shop".into(), folders: vec!["/dev/api".into()] }), r#"{"do":"project","id":null,"name":"shop","folders":["/dev/api"]}"#);
        assert_eq!(sent(Command::Move { key: "k".into(), project: "p".into() }), r#"{"do":"move","key":"k","project":"p"}"#);
    }

    #[test]
    fn reads_the_changes_the_bridge_writes() {
        let Output::Changes(Some(changes)) = serde_json::from_str(include_str!("../bridge/changes.fixture.json")).unwrap() else { panic!() };
        assert_eq!(changes.files.iter().map(|file| file.how).collect::<Vec<_>>(), [How::Changed, How::Added, How::Renamed]);
        assert_eq!(changes.shown.changes(), 2);
        assert!(changes.shown.now.iter().flatten().any(|piece| piece.mark && piece.look.is_none()));
        assert!(matches!(serde_json::from_str(r#"{"changes":null}"#).unwrap(), Output::Changes(None)));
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
